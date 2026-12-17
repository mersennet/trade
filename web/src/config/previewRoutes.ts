/**
 * Pages that exist as routes but are not products yet. They render behind one
 * shared "Preview" banner so nobody mistakes them for the live terminal.
 * Remove a route from here when it ships. (Pages that are hidden altogether
 * are in hiddenRoutes.ts; analytics, whales and competitions left this list
 * on 11 Dec 2026 when they became real.)
 */
export const PREVIEW_ROUTES: Record<string, string> = {
  '/create-market': 'New markets are not listed in the terminal yet: a market created on chain would not appear here, and creating one costs 100 MRSN.',
};

export function isPreviewRoute(pathname: string | null): boolean {
  return !!pathname && Object.prototype.hasOwnProperty.call(PREVIEW_ROUTES, pathname);
}
