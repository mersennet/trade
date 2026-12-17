import type { Metadata } from 'next';

// Route title (the root layout's template appends "· Mersennet Trade").
export const metadata: Metadata = { title: 'API How To', description: 'How to use the Mersennet API: REST and WebSocket endpoints.' };

export default function Layout({ children }: { children: React.ReactNode }) {
  return children;
}
