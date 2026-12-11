// After login: onboarding (no key on this device) or the wallet app. Its own chunk, so the login
// screen loads without the Solana SDK.
import { lazy, Suspense, useEffect, useMemo, useState } from "react";
import { PublicKey } from "@solana/web3.js";
import { Enshrinc, SHAPE_BALANCED } from "../../../../packages/enshrinc-sdk/src/index.ts";
import type { Config, Me } from "../lib/api.ts";
import { useAccount } from "../lib/account.tsx";
import { WalletProvider, useWallet } from "../lib/wallet.tsx";
import { useRoute } from "../lib/router.ts";
import { unhex } from "../lib/keystore.ts";
import { Splash } from "./frame.tsx";
import { ErrorScreen } from "../App.tsx";

const Shell = lazy(() => import("./app-shell.tsx"));
const Onboarding = lazy(() => import("../screens/onboarding.tsx"));

export default function Gate({ cfg, me, setMe }: { cfg: Config; me: Me; setMe(m: Me): void }) {
  const acc = useAccount();
  const [hasKey, setHasKey] = useState<boolean | null>(null);
  const [skip, setSkip] = useState(false);
  useEffect(() => {
    import("../lib/store.ts").then(({ store }) => store.keys()).then((ks) => setHasKey(ks.some((k) => me.vaults.some((v) => v.address === k.vault))));
  }, [me]);
  if (hasKey === null) return <Splash />;
  if (!hasKey && !skip) {
    if (!acc.walletsReady) return <Splash text="Connecting your Privy wallet…" />;
    const guardian = acc.wallets.find((w) => w.address === me.user.wallet)?.address ?? acc.wallets[0]?.address ?? null;
    return (
      <Suspense fallback={<Splash />}>
        <Onboarding cfg={cfg} me={me} guardian={guardian} onReady={(_, m) => { setMe(m); setHasKey(true); setSkip(false); }} onSkip={me.vaults.length > 0 ? () => setSkip(true) : undefined} />
      </Suspense>
    );
  }
  return (
    <WalletProvider cfg={cfg} me={me}>
      <Verified onRestore={() => setSkip(false)} />
    </WalletProvider>
  );
}

/** The vault address must be derivable from our key + guardian; a mismatch means someone is lying. */
function Verified({ onRestore }: { onRestore(): void }) {
  const w = useWallet();
  useRoute();
  const ok = useMemo(() => {
    const v = w.vault;
    if (!v) return false;
    try { return new Enshrinc(new PublicKey(w.cfg.programId)).vaultPda(unhex(v.pubkey), new PublicKey(v.guardian), SHAPE_BALANCED, v.depth).toBase58() === v.address && (!w.key || w.key.pubkey === v.pubkey.toLowerCase()); }
    catch { return false; }
  }, [w.vault, w.key, w.cfg.programId]);
  if (!ok) return <ErrorScreen text="This wallet's address does not match your SHRINCS key and Privy wallet. Do not deposit. Reload, and contact support if it persists." />;
  return <Suspense fallback={<Splash />}><Shell onRestore={onRestore} /></Suspense>;
}
