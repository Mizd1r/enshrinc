// App-wide wallet state: config, the user, their vault, the local sealed key, balances, and the
// signing sheet every SHRINCS action goes through (unlock → sign → co-sign → result).
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { api, errorText, type Balances, type Config, type Me, type VaultRef, type ActionJson } from "./api.ts";
import { store, type KeyRecord } from "./store.ts";
import { signer } from "./signer.ts";
import { runOwnerAction, runOwnerActionSelfPaid, RelayerUnavailable, STEP_TEXT, type GuardianWallet, type Step } from "./actions.ts";
import { useAccount } from "./account.tsx";
import { explorer } from "./format.ts";
import { Button, Field, Modal, Notice } from "../ui/kit.tsx";

export interface SignRequest { title: string; summary: ReactNode; action: ActionJson; done?: string }
interface WalletState {
  cfg: Config;
  me: Me;
  vault: VaultRef | null;
  key: KeyRecord | null;
  unlocked: boolean;
  guardian: GuardianWallet | null;
  balances: Balances | null;
  reloadMe(fresh?: boolean): Promise<Me>;
  reloadBalances(): Promise<void>;
  setKey(k: KeyRecord | null): void;
  sign(r: SignRequest): Promise<string | null>;
  unlock(): Promise<boolean>;
}
const Ctx = createContext<WalletState | null>(null);
export const useWallet = () => { const w = useContext(Ctx); if (!w) throw new Error("no wallet"); return w; };

export function WalletProvider({ cfg, me: me0, children }: { cfg: Config; me: Me; children: ReactNode }) {
  const acc = useAccount();
  const [me, setMe] = useState(me0);
  const [key, setKey] = useState<KeyRecord | null>(null);
  const [keyLoaded, setKeyLoaded] = useState(false);
  const [unlocked, setUnlocked] = useState(false);
  const [balances, setBalances] = useState<Balances | null>(null);
  const [sheet, setSheet] = useState<{ req: SignRequest; resolve(v: string | null): void } | null>(null);
  const [unlockReq, setUnlockReq] = useState<((ok: boolean) => void) | null>(null);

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
  const reloadBalances = useCallback(async () => { if (vaddr) setBalances(await api.balances(vaddr)); }, [vaddr]);

  const unlock = useCallback(() => new Promise<boolean>((resolve) => {
    if (unlocked) return resolve(true);
    setUnlockReq(() => resolve);
  }), [unlocked]);

  const sign = useCallback((req: SignRequest) => new Promise<string | null>((resolve) => setSheet({ req, resolve })), []);

  const value: WalletState = { cfg, me, vault, key, unlocked, guardian, balances, reloadMe, reloadBalances, setKey, sign, unlock };
  if (!keyLoaded) return null;
  return (
    <Ctx.Provider value={value}>
      {children}
      {unlockReq && key && <UnlockModal keyRec={key} onDone={(ok) => { unlockReq(ok); setUnlockReq(null); }} />}
      {sheet && vault && (
        <SignSheet
          req={sheet.req} cfg={cfg} vault={vault.address} guardian={guardian} unlocked={unlocked} keyRec={key}
          onClose={(sig) => { sheet.resolve(sig); setSheet(null); if (sig) void reloadBalances(); }}
        />
      )}
    </Ctx.Provider>
  );
}

export function UnlockModal({ keyRec, onDone }: { keyRec: KeyRecord; onDone(ok: boolean): void }) {
  return (
    <Modal title="Unlock your SHRINCS key" onClose={() => onDone(false)}>
      <PasswordUnlock keyRec={keyRec} onUnlocked={() => onDone(true)} />
    </Modal>
  );
}

function PasswordUnlock({ keyRec, onUnlocked }: { keyRec: KeyRecord; onUnlocked(): void }) {
  const [pw, setPw] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  return (
    <form onSubmit={async (e) => {
      e.preventDefault(); setBusy(true); setErr(null);
      try { await signer.unlock(keyRec.sealed, pw); onUnlocked(); }
      catch (x) { setErr(errorText(x)); } finally { setBusy(false); }
    }}>
      <p className="muted">The key is stored on this device, encrypted with your password. It is decrypted only inside this browser tab.</p>
      <Field label="Password"><input type="password" autoComplete="current-password" value={pw} onChange={(e) => setPw(e.target.value)} autoFocus /></Field>
      {err && <Notice kind="error">{err}</Notice>}
      <div className="row end"><Button type="submit" busy={busy} disabled={!pw}>{busy ? "Decrypting…" : "Unlock"}</Button></div>
    </form>
  );
}

const ORDER: Step[] = ["prepare", "sign", "guardian", "pay", "send", "done"];
function SignSheet({ req, cfg, vault, guardian, unlocked, keyRec, onClose }: {
  req: SignRequest; cfg: Config; vault: string; guardian: GuardianWallet | null; unlocked: boolean; keyRec: KeyRecord | null; onClose(sig: string | null): void;
}) {
  const [step, setStep] = useState<Step | null>(null);
  const [seen, setSeen] = useState<Step[]>([]);
  const [err, setErr] = useState<string | null>(null);
  const [sig, setSig] = useState<string | null>(null);
  // the relayer could not pay: offer the same action paid by the Privy wallet
  const [selfPay, setSelfPay] = useState<RelayerUnavailable | null>(null);
  const [errKind, setErrKind] = useState<"warn" | "error">("error");
  const running = useRef(false);
  const go = async (self = false) => {
    if (running.current) return;
    if (!guardian) { setErr("Your Privy wallet is not connected yet. Wait a moment or log in again."); return; }
    running.current = true; setErr(null); setSeen([]);
    const onStep = (x: Step) => { setStep(x); setSeen((p) => (p.includes(x) ? p : [...p, x])); };
    try {
      const s = self
        ? await runOwnerActionSelfPaid({ cfg, vault, action: req.action, guardian, prior: selfPay?.prior, onStep })
        : await runOwnerAction({ cfg, vault, action: req.action, guardian, onStep });
      setSig(s); setSelfPay(null);
    } catch (x) {
      const down = x instanceof RelayerUnavailable;
      if (down) setSelfPay(x);
      setErrKind(down ? "warn" : "error"); setErr(errorText(x)); setStep(null);
    } finally { running.current = false; }
  };
  const busy = step !== null && !sig && !err;
  return (
    <Modal title={req.title} onClose={() => !busy && onClose(sig)}>
      <div className="summary">{req.summary}</div>
      {!unlocked && keyRec && !sig ? (
        <PasswordUnlock keyRec={keyRec} onUnlocked={() => void go()} />
      ) : !keyRec ? (
        <Notice kind="warn">This device does not have your SHRINCS key. Restore it with your 24 words first.</Notice>
      ) : (
        <>
          {(busy || sig) && (
            <ol className="steps">
              {ORDER.filter((s) => s !== "done" && (s !== "guardian" || seen.includes("guardian")) && (s !== "pay" || seen.includes("pay"))).map((s) => (
                <li key={s} className={sig || (seen.includes(s) && s !== step) ? "ok" : s === step ? "now" : ""}>{STEP_TEXT[s]}</li>
              ))}
            </ol>
          )}
          {err && <Notice kind={errKind}>{err}</Notice>}
          {selfPay && !sig && !busy && (
            <p className="muted small" data-testid="selfpay-note">
              You can do it now with your Privy wallet <span className="mono">{guardian ? `${guardian.address.slice(0, 4)}…${guardian.address.slice(-4)}` : ""}</span> paying the network fee:
              about 0.00001–0.00005 SOL{req.action.kind === "withdraw_spl" ? ", plus ~0.002 SOL if the recipient has no account for this token yet" : ""}. A small deposit is also held for a few seconds and comes back when the action runs.
            </p>
          )}
          {sig ? (
            <>
              <Notice kind="ok">{req.done ?? "Done."} <a href={explorer(cfg.network, "tx", sig)} target="_blank" rel="noopener noreferrer">View transaction</a></Notice>
              <div className="row end"><Button onClick={() => onClose(sig)}>Close</Button></div>
            </>
          ) : (
            <div className="row end wrap">
              <Button kind="ghost" onClick={() => onClose(null)} disabled={busy}>Cancel</Button>
              {selfPay && !busy ? (
                <>
                  <Button kind="ghost" onClick={() => void go()}>Retry</Button>
                  <Button onClick={() => void go(true)}>Pay fee from Privy wallet</Button>
                </>
              ) : (
                <Button onClick={() => void go()} busy={busy}>{busy ? "Working…" : err ? "Try again" : "Sign with SHRINCS"}</Button>
              )}
            </div>
          )}
        </>
      )}
    </Modal>
  );
}
