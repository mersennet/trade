import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { isHiddenRoute } from '@/config/hiddenRoutes';

// Hidden until the chain supports it (config/hiddenRoutes.ts): while its path is
// in that list this route answers "not found", under the title of the
// not-found page. The page code stays in place.
const HIDDEN = isHiddenRoute('/funding-arb');

export const metadata: Metadata = {
  title: HIDDEN ? 'Page not found' : 'Funding arbitrage',
  robots: { index: false, follow: false },
};

export default function Layout({ children }: { children: React.ReactNode }) {
  if (HIDDEN) notFound();
  return children;
}
