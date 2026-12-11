import { lazy, Suspense, useEffect, useRef, useState } from "react";
import { RiRefreshLine } from "@remixicon/react";
import { api, errorText, type Config, type Me } from "./lib/api.ts";
import { useAccount } from "./lib/account.tsx";
import { coinMint, scanPath, wantsLogin, replace } from "./lib/router.ts";
import { isDesk, mandatePath } from "./lib/lend.ts";
import { signer } from "./lib/signer.ts";
import { Splash } from "./ui/frame.tsx";
import { Login, hasSession } from "./screens/login.tsx";

const Gate = lazy(() => import("./ui/gate.tsx"));
const Coin = lazy(() => import("./screens/coin.tsx"));
const Desk = lazy(() => import("./screens/desk.tsx"));
const Scan = lazy(() => import("./screens/scan.tsx"));

export default function App() {
  const acc = useAccount();
  const [cfg, setCfg] = useState<Config | null>(null);
  const [me, setMe] = useState<Me | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const opened = useRef(false);

  useEffect(() => { api.config().then(setCfg, (e) => setErr(errorText(e))); }, []);
  useEffect(() => {
    if (!acc.authenticated) { setMe(null); return; }
    void signer.warm().catch(() => {});
    let live = true;
    const load = (n = 0): void => {
      api.me().then((m) => live && setMe(m), (e) => { if (!live) return; if (n < 3) setTimeout(() => load(n + 1), 1500); else setErr(errorText(e)); });
    };
    load();
    return () => { live = false; };
  }, [acc.authenticated]);
  // "Open app" → /login: open the Privy window right away; a logged-in user goes straight on
  useEffect(() => {
    if (!acc.ready || !wantsLogin()) return;
    if (acc.authenticated) { replace("/"); return; }
    if (!opened.current) { opened.current = true; acc.login(); }
  }, [acc.ready, acc.authenticated, acc]);

  // public coin page of Enshrinc Launch: no login (only while the update is visible)
  const coin = coinMint();
  if (coin && !err) {
    if (!cfg) return <Splash />;
    if (cfg.features.launch) return <Suspense fallback={<Splash />}><Coin mint={coin} cfg={cfg} /></Suspense>;
  }
  // Quantum Exposure Scanner: public, no login (only while the update is visible)
  const scanAddr = scanPath();
  if (scanAddr !== null && !err) {
    if (!cfg) return <Splash />;
    if (cfg.features.scanner) return <Suspense fallback={<Splash />}><Scan initial={scanAddr} network={cfg.network} /></Suspense>;
  }
  // Lend your bag: trader desk and mandate pages need a login but no Enshrinc wallet (only while the update is visible)
  const mandate = mandatePath();
  if ((mandate || isDesk()) && !err) {
    if (!cfg) return <Splash />;
    if (cfg.features.lend) return <Suspense fallback={<Splash />}><Desk cfg={cfg} mandate={mandate} /></Suspense>;
  }
  if (err) return <ErrorScreen text={err} />;
  if (!acc.ready) return hasSession() && !wantsLogin() ? <Splash /> : <Login onLogin={null} />;
  if (!acc.authenticated) return <Login onLogin={acc.login} />;
  if (!cfg) return <Splash />;
  if (!me) return <Splash text="Loading your wallet…" />;
  return <Suspense fallback={<Splash />}><Gate cfg={cfg} me={me} setMe={setMe} /></Suspense>;
}

export function ErrorScreen({ text }: { text: string }) {
  return (
    <div className="grid min-h-dvh place-items-center bg-app-ground p-6" role="main">
      <div className="flex max-w-md flex-col items-center gap-4 rounded-[28px] bg-app-panel p-8 text-center">
        <p className="text-title-3-medium text-text-primary">Something went wrong</p>
        <p role="alert" className="text-body-regular text-down">{text}</p>
        <button type="button" onClick={() => location.reload()} className="inline-flex h-11 items-center gap-2 rounded-full bg-accent-500 px-5 text-body-medium text-white hover:bg-accent-600"><RiRefreshLine className="size-5" />Retry</button>
      </div>
    </div>
  );
}

