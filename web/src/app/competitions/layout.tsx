import type { Metadata } from 'next';

// Route title (the root layout's template appends "· Mersennet Trade").
export const metadata: Metadata = { title: 'Competitions', description: 'The weekly sprint: the three wallets with the most traded volume each week win bonus points. Standings, rules and past winners.' };

export default function Layout({ children }: { children: React.ReactNode }) {
  return children;
}
