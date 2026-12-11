import { lazy, Suspense, useEffect, useMemo, useState } from "react";
import { PublicKey } from "@solana/web3.js";
import { Enshrinc, SHAPE_BALANCED } from "../../../packages/enshrinc-sdk/src/index.ts";
import { api, errorText, endAdminPreview, type Config, type Me } from "./lib/api.ts";
import { useAccount } from "./lib/account.tsx";
import { WalletProvider, useWallet } from "./lib/wallet.tsx";
import { go, useRoute, coinMint, type Route } from "./lib/router.ts";
import { unhex } from "./lib/keystore.ts";
import { signer } from "./lib/signer.ts";
import { Onboarding } from "./pages/Onboarding.tsx";
import { Home } from "./pages/Home.tsx";
import { Button, Notice } from "./ui/kit.tsx";
import { Login, hasSession } from "./ui/Login.tsx";

const Terminal = lazy(() => import("./pages/Terminal.tsx").then((m) => ({ default: m.Terminal })));
const Keys = lazy(() => import("./pages/Keys.tsx").then((m) => ({ default: m.Keys })));
const History = lazy(() => import("./pages/History.tsx").then((m) => ({ default: m.History })));
const Tier = lazy(() => import("./pages/Tier.tsx").then((m) => ({ default: m.Tier })));
const Security = lazy(() => import("./pages/Security.tsx").then((m) => ({ default: m.Security })));
const Launch = lazy(() => import("./pages/Launch.tsx").then((m) => ({ default: m.Launch })));
const Coin = lazy(() => import("./pages/Coin.tsx").then((m) => ({ default: m.Coin })));

const NAV: [Route, string][] = [["/", "Wallet"], ["/terminal", "Terminal"], ["/keys", "Keys"], ["/history", "History"], ["/tier", "Tier"], ["/security", "Security"]];
/** Hidden updates add their sections only when the API lists them as switched on. */
const navFor = (cfg: Config): [Route, string][] => (cfg.features.launch ? [...NAV.slice(0, 2), ["/launch", "Launch"], ...NAV.slice(2)] : NAV);

export function Splash({ text = "Loading…" }: { text?: string }) {
  return <div className="splash" role="main"><img src="/favicon.svg" width={48} height={42} alt="" /><p className="muted">{text}</p></div>;
}

export default function App() {
  const acc = useAccount();
  const [cfg, setCfg] = useState<Config | null>(null);
  const [me, setMe] = useState<Me | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [skipRestore, setSkipRestore] = useState(false);

  useEffect(() => { api.config().then(setCfg, (e) => setErr(errorText(e))); void signer.warm().catch(() => {}); }, []);
  useEffect(() => {
    if (!acc.authenticated) { setMe(null); return; }
    let live = true;
    const load = (n = 0): void => {
      api.me().then((m) => live && setMe(m), (e) => { if (!live) return; if (n < 3) setTimeout(() => load(n + 1), 1500); else setErr(errorText(e)); });
    };
    load();
    return () => { live = false; };
  }, [acc.authenticated]);

  // public coin page of Enshrinc Launch: no login (only while the update is visible)
  const coin = coinMint();
  if (coin && !err) {
    if (!cfg) return <Splash />;
    if (cfg.features.launch) return <Suspense fallback={<Splash />}><Coin mint={coin} cfg={cfg} /></Suspense>;
  }
  if (err) return <div className="center-page"><Notice kind="error">{err}</Notice><Button onClick={() => location.reload()}>Retry</Button></div>;
  if (!acc.ready) return hasSession() ? <Splash /> : <Login onLogin={null} />;
  if (!acc.authenticated) return <Login onLogin={acc.login} />;
  if (!cfg) return <Splash />;
  if (!me) return <Splash text="Loading your wallet…" />;
  return <Gate cfg={cfg} me={me} setMe={setMe} skipRestore={skipRestore} onSkip={() => setSkipRestore(true)} />;
}

function Gate({ cfg, me, setMe, skipRestore, onSkip }: { cfg: Config; me: Me; setMe(m: Me): void; skipRestore: boolean; onSkip(): void }) {
  const acc = useAccount();
  const [hasKey, setHasKey] = useState<boolean | null>(null);
  useEffect(() => {
    import("./lib/store.ts").then(({ store }) => store.keys()).then((ks) => setHasKey(ks.some((k) => me.vaults.some((v) => v.address === k.vault))));
  }, [me]);
  if (hasKey === null) return <Splash />;
  if (!hasKey && !skipRestore) {
    if (!acc.walletsReady) return <Splash text="Connecting your Privy wallet…" />;
    const guardian = acc.wallets.find((w) => w.address === me.user.wallet)?.address ?? acc.wallets[0]?.address ?? null;
    return (
      <Frame>
        <Onboarding cfg={cfg} me={me} guardian={guardian} onReady={(_, m) => { setMe(m); setHasKey(true); }} />
        {me.vaults.length > 0 && <p className="center muted small"><button className="link" onClick={onSkip}>View balances without signing</button></p>}
      </Frame>
    );
  }
  return (
    <WalletProvider cfg={cfg} me={me}>
      <Shell />
    </WalletProvider>
  );
}

function Frame({ children }: { children: React.ReactNode }) {
  const acc = useAccount();
  return (
    <div className="app">
      <header className="top"><a href="/" className="logo" aria-label="Enshrinc"><img src="/logo.svg" alt="Enshrinc" width={132} height={28} /></a><div className="grow" />{acc.label && <span className="muted small hide-sm">{acc.label}</span>}<Button kind="quiet" onClick={() => void acc.logout()}>Log out</Button></header>
      <main>{children}</main>
    </div>
  );
}

function Shell() {
  const w = useWallet();
  const acc = useAccount();
  const route = useRoute();
  // the vault address must be derivable from our key + guardian; a mismatch means someone is lying
  const verified = useMemo(() => {
    const v = w.vault;
    if (!v) return false;
    try { return new Enshrinc(new PublicKey(w.cfg.programId)).vaultPda(unhex(v.pubkey), new PublicKey(v.guardian), SHAPE_BALANCED, v.depth).toBase58() === v.address && (!w.key || w.key.pubkey === v.pubkey.toLowerCase()); }
    catch { return false; }
  }, [w.vault, w.key, w.cfg.programId]);
  const nav = navFor(w.cfg);
  const page = route === "/launch" && w.cfg.features.launch ? <Launch /> : route === "/terminal" ? <Terminal /> : route === "/keys" ? <Keys /> : route === "/history" ? <History /> : route === "/tier" ? <Tier /> : route === "/security" ? <Security /> : <Home />;
  return (
    <div className="app">
      <header className="top">
        <a href="/" className="logo" aria-label="Enshrinc home" onClick={(e) => { e.preventDefault(); go("/"); }}><img src="/logo.svg" alt="Enshrinc" width={132} height={28} /></a>
        <nav className="nav">{nav.map(([r, l]) => <a key={r} href={r} className={route === r ? "on" : ""} onClick={(e) => { e.preventDefault(); go(r); }}>{l}</a>)}</nav>
        <div className="grow" />
        <button className={`lock ${w.unlocked ? "open" : ""}`} onClick={() => (w.unlocked ? void signer.lock() : void w.unlock())} title={w.unlocked ? "SHRINCS key unlocked: click to lock" : "SHRINCS key locked"} disabled={!w.key}>{w.unlocked ? "Unlocked" : "Locked"}</button>
        {acc.label && <span className="muted small hide-sm">{acc.label}</span>}
        <Button kind="quiet" onClick={() => void acc.logout()}>Log out</Button>
      </header>
      {w.cfg.network !== "mainnet-beta" && <div className="netbar">Network: {w.cfg.network}</div>}
      {w.cfg.preview && <div className="netbar">Admin preview: updates set to “admin only” are visible. <button className="linklike" onClick={endAdminPreview}>Exit preview</button></div>}
      <main>
        {!verified ? <Notice kind="error">This wallet's address does not match your SHRINCS key and Privy wallet. Do not deposit. Reload, and contact support if it persists.</Notice> : (
          <>
            {!w.key && <Notice kind="warn">View only: this device does not have your SHRINCS key. <button className="link" onClick={() => location.reload()}>Restore with 24 words</button> to send or manage keys.</Notice>}
            <Suspense fallback={<div className="page"><div className="card"><span className="skel" style={{ height: 240, width: "100%" }} /></div></div>}>{page}</Suspense>
          </>
        )}
      </main>
      <nav className="tabbar" aria-label="Sections">{nav.map(([r, l]) => <a key={r} href={r} className={route === r ? "on" : ""} onClick={(e) => { e.preventDefault(); go(r); }}>{l}</a>)}</nav>
      <footer className="foot muted small">Enshrinc — the first SHRINCS platform on Solana · <a href={`https://solscan.io/account/${w.cfg.programId}`} target="_blank" rel="noopener noreferrer">Program {w.cfg.programId.slice(0, 4)}…{w.cfg.programId.slice(-4)}</a> · <a href="https://github.com/Mizd1r/enshrinc" target="_blank" rel="noopener noreferrer">Source</a></footer>
    </div>
  );
}
