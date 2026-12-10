-- Exchange result per wallet, one row per hour (written by the API's results
-- job, api/src/services/accountResults.js; read by the leaderboard and by
-- GET /api/v1/account/:address/history).
--
--   result    = equity - (deposited - withdrawn), in MRSN: the "Exchange" figure
--               of the account page
--   equity    = native collateral on the order book + open PnL at the mark
--   deposited / withdrawn = the wallet's lifetime collateral deposits and
--               withdrawals (explorer database)
--   hour      = the hour the row belongs to (date_trunc('hour', now()))
--   taken_at  = when the value was measured; the job overwrites the row of the
--               current hour every 10 minutes, so a past hour keeps the last
--               value measured in it
--
-- Addresses are lower-case. About 180 wallets x 24 rows a day. Every read goes
-- through the primary key (one wallet, a range of hours).
-- Safe to apply more than once.
CREATE TABLE IF NOT EXISTS account_result_snapshots (
    address    TEXT        NOT NULL,
    hour       TIMESTAMPTZ NOT NULL,
    result     NUMERIC     NOT NULL,
    equity     NUMERIC     NOT NULL,
    deposited  NUMERIC     NOT NULL DEFAULT 0,
    withdrawn  NUMERIC     NOT NULL DEFAULT 0,
    taken_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
    PRIMARY KEY (address, hour)
);
