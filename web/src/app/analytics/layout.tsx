import type { Metadata } from 'next';

// Route title (the root layout's template appends "· Mersennet Trade").
export const metadata: Metadata = { title: 'Analytics', description: 'Your own trading on the Mersennet order book: result, volume and fills per day and market, maker and taker shares, busiest hours.' };

export default function Layout({ children }: { children: React.ReactNode }) {
  return children;
}
