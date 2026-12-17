import type { Metadata } from 'next';

// Route title (the root layout's template appends "· Mersennet Trade").
export const metadata: Metadata = { title: 'Large trades', description: 'Large fills by traders on the Mersennet order book, without the market-making bots and the Maker Vault.' };

export default function Layout({ children }: { children: React.ReactNode }) {
  return children;
}
