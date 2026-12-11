/* The logged-in app: header, banners, the current screen (each screen is its own chunk), footer,
   phone tab bar and toasts. */
import { lazy, Suspense } from "react";
import { Toaster } from "@/components/base/toast/toast";
import { useRoute } from "../lib/router.ts";
import { useWallet } from "../lib/wallet.tsx";
import { Banners, Footer, Header, MobileTabs } from "./shell.tsx";

const Home = lazy(() => import("../screens/home.tsx"));
const Trade = lazy(() => import("../screens/trade.tsx"));
const Keys = lazy(() => import("../screens/keys.tsx"));
const History = lazy(() => import("../screens/history.tsx"));
const Tier = lazy(() => import("../screens/tier.tsx"));
const Security = lazy(() => import("../screens/security.tsx"));
const Launch = lazy(() => import("../screens/launch.tsx"));
const Lend = lazy(() => import("../screens/lend.tsx"));
const Stealth = lazy(() => import("../screens/stealth.tsx"));

function Screen() {
  const route = useRoute();
  const f = useWallet().cfg.features;
  switch (route) {
    case "/trade": return <Trade />;
    case "/keys": return <Keys />;
    case "/history": return <History />;
    case "/tier": return <Tier />;
    case "/security": return <Security />;
    case "/launch": return f.launch ? <Launch /> : <Home />;
    case "/lend": return f.lend ? <Lend /> : <Home />;
    case "/stealth": return f.stealth ? <Stealth /> : <Home />;
    default: return <Home />;
  }
}

export default function Shell({ onRestore }: { onRestore(): void }) {
  const route = useRoute();
  return (
    <div className="mx-auto min-h-dvh max-w-[1680px]">
      <a href="#main" className="sr-only focus:not-sr-only focus:fixed focus:left-4 focus:top-4 focus:z-50 focus:rounded-full focus:bg-app-ink focus:px-4 focus:py-2 focus:text-app-panel">Skip to content</a>
      <Header />
      <div className="px-3 pt-3 sm:px-8"><Banners onRestore={onRestore} /></div>
      <main id="main" key={route}>
        <Suspense fallback={<div className="h-[60vh]" aria-busy="true" />}><Screen /></Suspense>
      </main>
      <Footer />
      <MobileTabs />
      <Toaster />
    </div>
  );
}
