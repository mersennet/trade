'use client';
/**
 * Shown once the chain is past the Season 1 freeze block (the API's sprint
 * answers carry `seasonEnded`): Season 1 points are final, and the sprint week
 * that was running is not awarded. Between the freeze and the new testnet the
 * terminal still trades, so the pages must not look like the season is on.
 */
export interface SeasonEnded { height: number }

export default function Season1Ended({ ended, sprint = false }: { ended: SeasonEnded; sprint?: boolean }) {
  return (
    <div className="bg-surface border border-border rounded-xl px-4 py-3.5 md:px-5" role="status" data-testid="season1-ended">
      <p className="text-sm text-foreground font-semibold">
        Season 1 ended at block <span className="font-mono">{ended.height.toLocaleString('en-US')}</span>
      </p>
      <p className="text-xs text-dim mt-1 leading-relaxed">
        Season 1 points are final: nothing after that block adds to them.
        {sprint ? ' The weekly sprint ended with the season, so this week has no prizes.' : ''}
        {' '}Trading still works here. Season 2 starts with the new public testnet.
      </p>
    </div>
  );
}
