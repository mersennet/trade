'use client';
import { useId, useState, type ReactNode } from 'react';
import { cn } from '@/lib/utils';

/**
 * A one-line heading that opens the block under it. The block stays mounted
 * while closed, so what it loads or watches keeps running (the privacy panel
 * probes the chain from inside one).
 */
export default function Disclosure({ title, hint, defaultOpen = false, className, children }: {
  title: ReactNode;
  /** A short value shown at the right of the heading while closed. */
  hint?: ReactNode;
  defaultOpen?: boolean;
  className?: string;
  children: ReactNode;
}) {
  const [open, setOpen] = useState(defaultOpen);
  const id = useId();
  return (
    <div className={cn('bg-surface shrink-0', className)}>
      <button
        type="button"
        aria-expanded={open}
        aria-controls={id}
        onClick={() => setOpen((v) => !v)}
        className="w-full flex items-center justify-between gap-2 px-3 py-2.5 text-[12px] font-medium text-muted hover:text-foreground transition-colors"
      >
        <span className="truncate">{title}</span>
        <span className="flex items-center gap-2 shrink-0 text-dim">
          {!open && hint ? <span className="font-normal">{hint}</span> : null}
          <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden className={cn('transition-transform motion-reduce:transition-none', open && 'rotate-180')}>
            <polyline points="6 9 12 15 18 9" />
          </svg>
        </span>
      </button>
      <div id={id} hidden={!open}>{children}</div>
    </div>
  );
}
