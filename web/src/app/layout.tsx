import type { Metadata } from 'next';
import './globals.css';
import '@/shared/siteMenu.css';
import Providers from '@/components/Providers';
import Shell from '@/components/layout/Shell';
import BottomBar from '@/components/layout/BottomBar';
import StatusLine from '@/components/layout/StatusLine';
import WrongNetworkModal from '@/components/shared/WrongNetworkModal';
import WelcomeModal from '@/components/beta/WelcomeModal';

const SITE_URL = 'https://trade.mersennet.com';
const OG_IMAGE = `${SITE_URL}/og-image.png`;

export const metadata: Metadata = {
  metadataBase: new URL(SITE_URL),
  title: {
    default: 'Mersennet Trade: Perpetuals on the Native On-Chain Order Book',
    template: '%s · Mersennet Trade',
  },
  description: 'Trade perpetuals (MRSN, BTC, ETH, SOL and more) on Mersennet, the zero-knowledge L1 with a native on-chain order book and permissionless market listing. Atomic matching, testnet MRSN from the faucet.',
  applicationName: 'Mersennet Trade',
  keywords: ['Mersennet', 'MRSN', 'perpetuals', 'perps', 'DEX', 'DeFi', 'on-chain', 'derivatives', 'zero-knowledge', 'CLOB'],
  authors: [{ name: 'Mersennet' }],
  // No global `alternates.canonical`: the root layout's value is inherited by
  // every route, which would declare the redirecting homepage as canonical for
  // /trade, /markets, etc. and risk deindexing them.
  openGraph: {
    title: 'Mersennet Trade: Perpetuals on the Native On-Chain Order Book',
    description: 'Trade perps on Mersennet\u2019s native on-chain order book. Atomic matching, permissionless listings, free testnet MRSN.',
    url: SITE_URL,
    siteName: 'Mersennet Trade',
    type: 'website',
    locale: 'en_US',
    images: [{ url: OG_IMAGE, width: 1200, height: 630, alt: 'Mersennet Trade: Perpetuals on Mersennet' }],
  },
  twitter: {
    card: 'summary_large_image',
    site: '@mersennetlabs',
    title: 'Mersennet Trade: Perpetuals on Mersennet',
    description: 'On-chain perpetual futures on the Mersennet zero-knowledge L1.',
    images: [OG_IMAGE],
  },
  icons: {
    icon: [
      { url: '/favicon.ico', sizes: '48x48' },
      { url: '/favicon.svg', type: 'image/svg+xml' },
      { url: '/icon-192.png', sizes: '192x192', type: 'image/png' },
      { url: '/icon-512.png', sizes: '512x512', type: 'image/png' },
    ],
    apple: '/apple-touch-icon.png',
  },
  robots: {
    index: true,
    follow: true,
    googleBot: { index: true, follow: true, 'max-image-preview': 'large' },
  },
  other: {
    'apple-mobile-web-app-title': 'Mersennet Trade',
  },
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en" suppressHydrationWarning>
      <head>
        {/* Apply the persisted theme before first paint to avoid a black flash
            for light-mode users (zustand persists under "mersennet-trade-store"). */}
        <script
          dangerouslySetInnerHTML={{
            __html: `(function(){try{var t='dark';var s=localStorage.getItem('mersennet-trade-store');if(s){var p=JSON.parse(s);if(p&&p.state&&p.state.theme){t=p.state.theme;}}document.documentElement.setAttribute('data-theme',t);}catch(e){document.documentElement.setAttribute('data-theme','dark');}})();`,
          }}
        />
        <link rel="manifest" href="/manifest.json" />
        <meta name="theme-color" content="#0c0e0d" />
        <meta name="apple-mobile-web-app-capable" content="yes" />
        <meta name="apple-mobile-web-app-status-bar-style" content="black-translucent" />
        {/* Fonts are self-hosted (public/fonts, variable woff2, latin): no third-party request on the critical path. */}
        <link rel="preload" href="/fonts/JetBrainsMono.woff2" as="font" type="font/woff2" crossOrigin="anonymous" />
        <link rel="preload" href="/fonts/SchibstedGrotesk.woff2" as="font" type="font/woff2" crossOrigin="anonymous" />
      </head>
      <body className="antialiased overscroll-none">
        <Providers>
          {/* Sidebar, header, announcement strip, main and footer; /trade is
              viewport-high with an internal scroll, every other page scrolls
              the document (see Shell). */}
          <Shell>{children}</Shell>
          <BottomBar />
          <StatusLine />
          <WelcomeModal />
          <WrongNetworkModal />
        </Providers>
      </body>
    </html>
  );
}
