/**
 * Pages that are hidden until the chain supports them (founder's decision,
 * 11 Dec 2026). A hidden path answers "not found": its layout calls
 * `notFound()` when the path is in this list. It has no link in any menu, the
 * command palette, the shortcuts, the footer or the sitemap. The page code
 * stays in place: to bring a page back, remove its line here (and, when it
 * has API routes, its line in api/src/middleware/hiddenFeatures.js).
 *
 * /copy-trading is hidden for now and will be rebuilt after the launch.
 */
export const HIDDEN_ROUTES: readonly string[] = [
  '/spot',
  '/options',
  '/otc',
  '/copy-trading',
  '/ai-agents',
  '/paper-trading',
  '/funding-arb',
  '/governance',
  '/sub-accounts',
];

/** True for a hidden path and anything under it. */
export function isHiddenRoute(pathname: string | null | undefined): boolean {
  if (!pathname) return false;
  return HIDDEN_ROUTES.some((p) => pathname === p || pathname.startsWith(`${p}/`));
}
