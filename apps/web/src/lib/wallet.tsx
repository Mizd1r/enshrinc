// App-wide wallet state: config, the user, their vault, the local sealed key, balances, and the
// modal flows every screen shares: Receive, Send, Unlock and the SHRINCS signing sheet
// (unlock → sign → co-sign → result).
import { createContext, lazy, Suspense, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from "react";
import { api, ApiError, type Balances, type Config, type Me, type VaultRef, type ActionJson } from "./api.ts";
import { store, type KeyRecord } from "./store.ts";
import { signer } from "./signer.ts";
import type { GuardianWallet } from "./actions.ts";
import { useAccount } from "./account.tsx";

const Flows = lazy(() => import("../ui/flows.tsx"));

export interface SignRequest { title: string; summary: { k: string; v: ReactNode }[]; action: ActionJson; done?: string }
interface WalletState {
  cfg: Config;
  me: Me;
  vault: VaultRef | null;
  key: KeyRecord | null;
  unlocked: boolean;
  guardian: GuardianWallet | null;
  balances: Balances | null;
  /** when balances were last read (ms), null before the first read */
  balancesAt: number | null;
  /** the API could not be reached on the last refresh */
  offline: boolean;
  reloadMe(fresh?: boolean): Promise<Me>;
  reloadBalances(): Promise<void>;
  setKey(k: KeyRecord | null): void;
  sign(r: SignRequest): Promise<string | null>;
  unlock(): Promise<boolean>;
  receive(): void;
  send(mint?: string): void;
}
const Ctx = createContext<WalletState | null>(null);
export const useWallet = () => { const w = useContext(Ctx); if (!w) throw new Error("no wallet"); return w; };

export type Sheet = { req: SignRequest; resolve(v: string | null): void };
export type Modal = { kind: "receive" } | { kind: "send"; mint?: string } | { kind: "unlock"; resolve(ok: boolean): void } | { kind: "sign"; sheet: Sheet };

export function WalletProvider({ cfg, me: me0, children }: { cfg: Config; me: Me; children: ReactNode }) {
  const acc = useAccount();
  const [me, setMe] = useState(me0);
  const [key, setKey] = useState<KeyRecord | null>(null);
  const [keyLoaded, setKeyLoaded] = useState(false);
  const [unlocked, setUnlocked] = useState(false);
  const [balances, setBalances] = useState<Balances | null>(null);
  const [balancesAt, setBalancesAt] = useState<number | null>(null);
  const [offline, setOffline] = useState(false);
  const [modal, setModal] = useState<Modal | null>(null);

  // the vault this device holds the key for, else the newest one
  const vault = useMemo(() => (key ? me.vaults.find((v) => v.address === key.vault) : null) ?? me.vaults[0] ?? null, [me, key]);
  const guardian = useMemo(() => acc.wallets.find((w) => w.address === (vault?.guardian ?? me.user.wallet)) ?? null, [acc.wallets, vault, me]);

  useEffect(() => {
    (async () => {
      const keys = await store.keys();
      setKey(keys.find((k) => me.vaults.some((v) => v.address === k.vault)) ?? null);
      setKeyLoaded(true);
    })();
  }, [me.vaults]);
  useEffect(() => {
    signer.status().then((s) => setUnlocked(s.unlocked && !!key && s.pubkey === key.pubkey));
    return signer.onChange((u) => setUnlocked(u)) as unknown as () => void;
  }, [key]);

  const reloadMe = useCallback(async (fresh = false) => { const m = await api.me(fresh); setMe(m); return m; }, []);
  const vaddr = vault?.address;
  const reloadBalances = useCallback(async () => {
    if (!vaddr) return;
    try { setBalances(await api.balances(vaddr)); setBalancesAt(Date.now()); setOffline(false); }
    catch (e) { if (e instanceof ApiError && e.code === "network") setOffline(true); throw e; }
  }, [vaddr]);

  const unlock = useCallback(() => new Promise<boolean>((resolve) => {
    if (unlocked) return resolve(true);
    setModal({ kind: "unlock", resolve });
  }), [unlocked]);
  const sign = useCallback((req: SignRequest) => new Promise<string | null>((resolve) => setModal({ kind: "sign", sheet: { req, resolve } })), []);
  const receive = useCallback(() => setModal({ kind: "receive" }), []);
  const send = useCallback((mint?: string) => setModal({ kind: "send", mint }), []);

  const value: WalletState = { cfg, me, vault, key, unlocked, guardian, balances, balancesAt, offline, reloadMe, reloadBalances, setKey, sign, unlock, receive, send };
  if (!keyLoaded) return null;
  return (
    <Ctx.Provider value={value}>
      {children}
      {modal && (
        <Suspense fallback={null}>
          <Flows modal={modal} onClose={(sig) => {
            if (modal.kind === "sign") { modal.sheet.resolve(sig ?? null); if (sig) void reloadBalances().catch(() => {}); }
            if (modal.kind === "unlock") modal.resolve(!!sig);
            setModal(null);
          }} onSign={(req) => new Promise<string | null>((resolve) => setModal({ kind: "sign", sheet: { req, resolve } }))} />
        </Suspense>
      )}
    </Ctx.Provider>
  );
}
