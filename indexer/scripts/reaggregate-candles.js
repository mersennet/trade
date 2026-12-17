#!/usr/bin/env node
// One-off: build the trade candles of every resolution again from the `trades`
// table, for a time range (default: every trade stored).
//
// Why: until the aggregation wrote whole buckets only, a bucket lost volume as
// the one-day window slid past it, so candles older than a day hold the volume
// and trade count of a few trades. This writes each bucket from ALL the trades
// inside its own time range, through the same code as the indexer's regular
// aggregation (blocks.js rebuildCandles): same price scale (rows as stored),
// same relist rule (a relisted market's trades below its relist block stay out
// of the candles), same replacement of an oracle candle by a trade candle.
//
// Safe to run while the indexer runs (it must be the fixed indexer, else the
// old one empties the buckets again). Idempotent: a row is rewritten only when
// it differs, so a second run writes 0 rows. One short statement per
// resolution and day (per week for 1w); no table lock, no long transaction.
// Oracle candles of buckets without trades are not touched.
//
//   node scripts/reaggregate-candles.js [options]
//     --from <time>        first moment of the range (ISO, e.g. 2026-11-01 or 2026-11-01T06:00:00Z)
//     --to <time>          last moment of the range (default: the newest trade)
//     --resolution <list>  e.g. 1h,4h (default: 1m,5m,15m,1h,4h,1d,1w)
//     --market <list>      market ids, e.g. 2,3 (default: all)
//     --dry-run            write nothing; count the rows that would be written
//     --drop-stale         delete trade candles whose bucket holds no trade (default: count them, keep them)
//     --pause-ms <n>       wait between statements (default 0)
//
// DATABASE_URL must be set (inside the indexer container it is).
'use strict';
try { require('dotenv').config({ path: require('path').join(__dirname, '..', '.env'), override: true }); } catch (_) { /* ok */ }
const { Pool } = require('pg');
const { rebuildCandles, RESOLUTIONS } = require('../blocks');

function parseArgs(argv) {
  const o = { from: null, to: null, resolutions: null, markets: null, dryRun: false, dropStale: false, pauseMs: 0 };
  const time = (flag, v) => {
    const d = new Date(/[zZ]|[+-]\d\d:?\d\d$/.test(v) ? v : (v.includes('T') || v.includes(' ') ? `${v.replace(' ', 'T')}Z` : `${v}T00:00:00Z`));
    if (!v || Number.isNaN(d.getTime())) throw new Error(`${flag}: not a time: ${v}`);
    return d;
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const next = () => { if (i + 1 >= argv.length) throw new Error(`${a} needs a value`); return argv[++i]; };
    if (a === '--from') o.from = time(a, next());
    else if (a === '--to') o.to = time(a, next());
    else if (a === '--resolution') {
      const want = next().split(',').map((s) => s.trim()).filter(Boolean);
      o.resolutions = RESOLUTIONS.filter(([r]) => want.includes(r));
      if (o.resolutions.length !== want.length) throw new Error(`--resolution: valid values are ${RESOLUTIONS.map(([r]) => r).join(',')}`);
    } else if (a === '--market') {
      o.markets = next().split(',').map((s) => Number(s.trim()));
      if (o.markets.some((m) => !Number.isInteger(m) || m <= 0)) throw new Error('--market: market ids are positive integers');
    } else if (a === '--dry-run') o.dryRun = true;
    else if (a === '--drop-stale') o.dropStale = true;
    else if (a === '--pause-ms') { o.pauseMs = Number(next()); if (!(o.pauseMs >= 0)) throw new Error('--pause-ms: not a number'); }
    else if (a === '-h' || a === '--help') o.help = true;
    else throw new Error(`unknown option ${a}`);
  }
  return o;
}

const iso = (d) => new Date(d).toISOString().replace('.000Z', 'Z');
const n = (v) => Number(v).toLocaleString('en-US');

async function main() {
  let opt;
  try { opt = parseArgs(process.argv.slice(2)); } catch (e) { console.error(`reaggregate-candles: ${e.message} (see --help)`); process.exit(2); }
  if (opt.help) {
    console.log(require('fs').readFileSync(__filename, 'utf8').split('\n').filter((l) => l.startsWith('//')).map((l) => l.slice(3)).join('\n'));
    return;
  }
  if (!process.env.DATABASE_URL) { console.error('reaggregate-candles: DATABASE_URL is not set'); process.exit(2); }
  const pool = new Pool({ connectionString: process.env.DATABASE_URL, max: 1 });
  try {
    const have = (await pool.query("SELECT to_regclass('trades') AS t, to_regclass('candles') AS c, to_regclass('market_relists') AS r")).rows[0];
    if (!have.t || !have.c || !have.r) {
      throw new Error('the tables trades, candles and market_relists must exist (the indexer creates market_relists when it starts)');
    }
    // The range: the trades stored, narrowed by --from / --to / --market.
    const where = [];
    const params = [];
    if (opt.from) { params.push(opt.from.toISOString()); where.push(`block_timestamp >= $${params.length}::timestamptz`); }
    if (opt.to) { params.push(opt.to.toISOString()); where.push(`block_timestamp <= $${params.length}::timestamptz`); }
    if (opt.markets) { params.push(opt.markets); where.push(`market_id = ANY($${params.length}::int[])`); }
    const span = (await pool.query(
      `SELECT COUNT(*) AS trades, MIN(block_timestamp) AS lo, MAX(block_timestamp) AS hi, array_agg(DISTINCT market_id) AS markets
         FROM trades ${where.length ? `WHERE ${where.join(' AND ')}` : ''}`, params)).rows[0];
    if (Number(span.trades) === 0) { console.log('No trades in the range: nothing to do.'); return; }
    const from = opt.from || span.lo;
    const to = opt.to || span.hi;
    // Every market named in a statement: it then reads its day through the
    // (market_id, block_timestamp) index and not the whole table. Markets that
    // only have trade candles are included so that stale ones are seen.
    const charted = (await pool.query('SELECT DISTINCT market_id FROM candles WHERE trade_count > 0')).rows.map((r) => r.market_id);
    const markets = [...new Set([...span.markets, ...charted])].filter((m) => !opt.markets || opt.markets.includes(m)).sort((a, b) => a - b);
    const relists = (await pool.query('SELECT market_id, height FROM market_relists ORDER BY 1')).rows;
    console.log(`Candles from trades${opt.dryRun ? ' (dry run: nothing is written)' : ''}`);
    console.log(`  range        ${iso(from)} to ${iso(to)} (widened to whole buckets of each resolution)`);
    console.log(`  trades       ${n(span.trades)} in market(s) ${span.markets.join(', ')}`);
    console.log(`  relists      ${relists.length ? relists.map((r) => `market ${r.market_id} charted from block ${r.height}`).join('; ') : 'none'}`);
    console.log(`  resolutions  ${(opt.resolutions || RESOLUTIONS).map(([r]) => r).join(', ')}`);

    const started = Date.now();
    const per = new Map();
    let lastLine = 0;
    const total = await rebuildCandles(pool, {
      from, to, markets, dryRun: opt.dryRun, removeEmpty: opt.dropStale, resolutions: opt.resolutions || RESOLUTIONS, pauseMs: opt.pauseMs,
      onStep: (s) => {
        const p = per.get(s.res) || { buckets: 0, written: 0, stale: 0 };
        p.buckets += s.buckets; p.written += s.written; p.stale += s.stale;
        per.set(s.res, p);
        if (Date.now() - lastLine >= 2000 || s.done === s.steps) {
          lastLine = Date.now();
          console.log(`  [${String(Math.floor((s.done / s.steps) * 100)).padStart(3)}%] step ${s.done}/${s.steps}  ${s.res.padEnd(3)} up to ${iso(s.to)}  ` +
            `${n(total_(per, 'written'))} rows ${opt.dryRun ? 'to write' : 'written'} so far  ${((Date.now() - started) / 1000).toFixed(0)} s`);
        }
      },
    });
    console.log(`Done in ${((Date.now() - started) / 1000).toFixed(1)} s, ${total.steps} statements.`);
    const verb = opt.dryRun ? 'would write' : 'wrote';
    for (const [res, p] of per) {
      console.log(`  ${res.padEnd(3)}  ${n(p.buckets).padStart(9)} buckets with trades   ${verb} ${n(p.written).padStart(9)}   ` +
        `${n(p.stale).padStart(6)} trade candles without trades${p.stale ? (opt.dropStale && !opt.dryRun ? ' (deleted)' : ' (kept)') : ''}`);
    }
    console.log(`  all  ${n(total.buckets).padStart(9)} buckets with trades   ${verb} ${n(total.written).padStart(9)}   ${n(total.stale).padStart(6)} trade candles without trades`);
    if (total.stale && !opt.dropStale) {
      console.log('Trade candles whose bucket holds no trade were kept as they are. Run again with --drop-stale to delete them.');
    }
    if (!opt.dryRun) console.log('Run it again to check: a second run writes 0 rows (new trades of the current buckets aside).');
  } finally {
    await pool.end();
  }
}

function total_(per, key) { let t = 0; for (const p of per.values()) t += p[key]; return t; }

main().catch((e) => { console.error(`reaggregate-candles: ${e.message}`); process.exit(1); });
