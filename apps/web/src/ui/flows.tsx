/* Modal flows shared by every screen: Receive, Send / Withdraw, Unlock and the
   SHRINCS signing stepper. Loaded on first use (own chunk). */
import { useEffect, useRef, useState } from "react";
import QRCode from "qrcode";
import { PublicKey } from "@solana/web3.js";
import { RiArrowRightUpLine, RiCheckLine, RiErrorWarningLine, RiExternalLinkLine, RiLock2Line, RiLockUnlockLine, RiQrCodeLine, RiSendPlaneLine, RiShieldCheckLine, RiWallet3Line } from "@remixicon/react";
import { cx } from "@/utils/cx";
import { Modal, ModalBody, ModalFooter, ModalHeader } from "@/components/base/modal/modal";
import { Button } from "@/components/base/buttons/button";
import { Input } from "@/components/base/input/input";
import { Select, SelectItem } from "@/components/base/select/select";
import { useWallet, type Modal as ModalState, type SignRequest } from "../lib/wallet.tsx";
import { errorText } from "../lib/api.ts";
import { signer } from "../lib/signer.ts";
import type { KeyRecord } from "../lib/store.ts";
import { runOwnerAction, runOwnerActionSelfPaid, RelayerUnavailable, STEP_TEXT, type Step } from "../lib/actions.ts";
import { explorer, fromBase, isAddress, short, sol, toBase, usd, SOL_MINT } from "../lib/format.ts";
import { Callout, Row, Shield, Spinner, Steps, TokenIcon, copy } from "./kit.tsx";

export default function Flows({ modal, onClose, onSign }: { modal: ModalState; onClose(sig?: string | null): void; onSign(r: SignRequest): Promise<string | null> }) {
  if (modal.kind === "receive") return <ReceiveModal onClose={() => onClose()} />;
  if (modal.kind === "send") return <SendModal mint={modal.mint} onClose={() => onClose()} onSign={(r) => void onSign(r)} />;
  if (modal.kind === "unlock") return <UnlockModal onClose={(ok) => onClose(ok ? "ok" : null)} />;
  return <SignModal req={modal.sheet.req} onClose={(sig) => onClose(sig)} />;
}

/* ── Receive ──────────────────────────────────────────────────────────── */

export function Qr({ value, className }: { value: string; className?: string }) {
  const [src, setSrc] = useState<string | null>(null);
  useEffect(() => { void QRCode.toDataURL(value, { margin: 0, width: 448, color: { dark: "#0a0a0a", light: "#ffffff" } }).then(setSrc); }, [value]);
  return <div className={cx("rounded-2xl bg-white p-4", className)}>{src && <img src={src} alt="QR code of your Enshrinc wallet address" className="size-full" />}</div>;
}

function ReceiveModal({ onClose }: { onClose(): void }) {
  const w = useWallet();
  const a = w.vault!.address;
  return (
    <Modal isOpen onOpenChange={(o) => !o && onClose()} size="sm">
      <ModalHeader title="Receive" description="Send SOL or any SPL token to this address, from any wallet or exchange." icon={RiQrCodeLine} />
      <ModalBody>
        <div className="flex flex-col items-center gap-4" data-testid="receive">
          <Qr value={a} className="size-56 border border-border-button-default" />
          <Shield />
          <div className="w-full rounded-2xl bg-app-tray p-3">
            <p className="text-caption-1-regular text-text-tertiary">Your Enshrinc wallet</p>
            <p className="num mono mt-1 break-all text-body-2-regular text-text-primary" data-testid="vault-address">{a}</p>
          </div>
          <p className="text-center text-caption-1-regular text-text-tertiary">
            Use the Solana network{w.cfg.network !== "mainnet-beta" ? ` (${w.cfg.network})` : ""}. Deposits show up here in a few seconds.
            {w.cfg.pause.deposits && " Deposits are paused by the operator right now: wait before sending."}
          </p>
        </div>
      </ModalBody>
      <ModalFooter>
        <Button variant="secondary" leadingIcon={RiExternalLinkLine} onClick={() => window.open(explorer(w.cfg.network, "account", a), "_blank", "noopener")}>Solscan</Button>
        <Button onClick={() => copy(a)}>Copy address</Button>
      </ModalFooter>
    </Modal>
  );
}

/* ── Send / Withdraw ─────────────────────────────────────────────────── */

type Asset = { mint: string; symbol: string; name: string; decimals: number; amount: string; icon: string | null; usd: number | null };

function SendModal({ mint: mint0, onClose, onSign }: { mint?: string; onClose(): void; onSign(r: SignRequest): void }) {
  const w = useWallet();
  const b = w.balances;
  const assets: Asset[] = b ? [
    { mint: SOL_MINT, symbol: "SOL", name: "Solana", decimals: 9, amount: b.vault.spendableLamports, icon: null, usd: b.sol.usd },
    ...b.tokens.map((t) => ({ mint: t.mint, symbol: t.symbol ?? short(t.mint), name: t.name ?? "Unknown token", decimals: t.decimals, amount: t.amount, icon: t.icon, usd: t.usd })),
  ] : [];
  const [mint, setMint] = useState(mint0 && assets.some((a) => a.mint === mint0) ? mint0 : SOL_MINT);
  const [to, setTo] = useState("");
  const [amt, setAmt] = useState("");
  const [step, setStep] = useState<"form" | "review">("form");
  const a = assets.find((x) => x.mint === mint);
  let amtErr: string | null = null, toErr: string | null = null, base: bigint | null = null;
  const dest = to.trim();
  if (dest && !isAddress(dest)) toErr = "Not a valid Solana address";
  else if (dest && dest === w.vault!.address) toErr = "That is this wallet's own address";
  if (amt && a) {
    try { base = toBase(amt, a.decimals); if (base <= 0n) amtErr = "Amount must be above 0"; else if (base > BigInt(a.amount)) amtErr = `More than available (${fromBase(a.amount, a.decimals)} ${a.symbol})`; }
    catch (x) { amtErr = (x as Error).message; }
  }
  const ready = !!a && !amtErr && !toErr && base !== null && base > 0n && isAddress(dest);
  const uiAmt = a && base !== null ? fromBase(base, a.decimals, a.decimals) : "";
  const usdOf = a && base !== null && a.usd !== null && BigInt(a.amount) > 0n ? (a.usd * Number(base)) / Number(a.amount) : null;

  const submit = () => {
    const d = new PublicKey(dest).toBase58();
    const action = mint === SOL_MINT ? { kind: "withdraw_sol" as const, to: d, amount: base!.toString() } : { kind: "withdraw_spl" as const, mint, to: d, amount: base!.toString() };
    onSign({ title: `Send ${uiAmt} ${a!.symbol}`, action, done: "Sent.", summary: [{ k: "Amount", v: `${uiAmt} ${a!.symbol}` }, { k: "To", v: <span className="mono">{short(d, 6)}</span> }, { k: "Signed by", v: "SHRINCS key on this device" }] });
  };

  return (
    <Modal isOpen onOpenChange={(o) => !o && onClose()} size="md">
      <ModalHeader title={step === "form" ? "Send / Withdraw" : "Review & sign"} description={step === "form" ? "Move funds out of your wallet. Only your SHRINCS key can sign this." : "Check what, how much and where. This can’t be undone."} icon={RiSendPlaneLine} />
      <ModalBody>
        {!b ? <div className="grid h-40 place-items-center"><Spinner /></div> : step === "form" ? (
          <div className="flex flex-col gap-4">
            <Select label="Token" selectedKey={mint} onSelectionChange={(k) => { setMint(String(k)); setAmt(""); }} triggerClassName="w-full" popoverClassName="w-(--trigger-width)" className="gap-1.5">
              {assets.map((x) => (
                <SelectItem key={x.mint} id={x.mint} textValue={x.symbol}>
                  <span className="flex w-full min-w-0 items-center gap-2"><TokenIcon src={x.icon} mint={x.mint} symbol={x.symbol} size={20} /><span className="truncate text-text-primary">{x.symbol}</span><span className="num ml-auto shrink-0 text-text-tertiary">{fromBase(x.amount, x.decimals, 4)}</span></span>
                </SelectItem>
              ))}
            </Select>
            <Input label="Recipient address" placeholder="Solana address" value={to} onChange={setTo} isInvalid={!!toErr} errorMessage={toErr ?? undefined} inputDir="ltr" autoComplete="off" spellCheck="false" />
            <Input label="Amount" placeholder="0.00" value={amt} onChange={setAmt} inputMode="decimal" isInvalid={!!amtErr} errorMessage={amtErr ?? undefined}
              hint={a ? `Available: ${fromBase(a.amount, a.decimals)} ${a.symbol}${a.usd !== null ? ` · ${usd(a.usd)}` : ""}${mint === SOL_MINT ? " (the wallet keeps its rent reserve)" : ""}` : undefined}
              trailingAddon={<button type="button" className="mr-1 rounded-md bg-accent-100 px-2 py-0.5 text-caption-1-semibold text-accent-700" onClick={() => a && setAmt(fromBase(a.amount, a.decimals, a.decimals).replace(/,/g, ""))}>Max</button>} />
          </div>
        ) : (
          <div className="flex flex-col gap-4">
            <div className="flex items-center gap-3 rounded-2xl bg-app-tray p-4">
              <TokenIcon src={a!.icon} mint={a!.mint} symbol={a!.symbol} size={44} />
              <div className="min-w-0">
                <p className="num truncate text-title-2-medium text-text-primary">{uiAmt} {a!.symbol}</p>
                {usdOf !== null && <p className="num text-body-regular text-text-secondary">≈ {usd(usdOf)}</p>}
              </div>
            </div>
            <div className="divide-y divide-app-line">
              <Row k="To" v={<span className="mono">{short(dest, 6)}</span>} />
              <Row k="Signed by" v="SHRINCS key · this browser" />
              <Row k="Network fee" v={<span className="text-up">0 for you · paid by Enshrinc</span>} />
            </div>
            <p className="rounded-xl bg-accent-50 p-3 text-caption-1-regular text-accent-800">Signed with your SHRINCS key in this browser. Network fees are paid by Enshrinc.</p>
          </div>
        )}
      </ModalBody>
      <ModalFooter>
        {step === "form" ? (
          <>
            <Button variant="secondary" onClick={onClose}>Cancel</Button>
            <Button disabled={!ready} onClick={() => setStep("review")} trailingIcon={RiArrowRightUpLine}>Review</Button>
          </>
        ) : (
          <>
            <Button variant="secondary" onClick={() => setStep("form")}>Back</Button>
            <Button leadingIcon={RiShieldCheckLine} onClick={submit}>Review &amp; sign</Button>
          </>
        )}
      </ModalFooter>
    </Modal>
  );
}

/* ── Unlock ──────────────────────────────────────────────────────────── */

function PasswordForm({ keyRec, onUnlocked, id }: { keyRec: KeyRecord; onUnlocked(): void; id: string }) {
  const [pw, setPw] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  return (
    <form id={id} className="flex flex-col gap-3" onSubmit={async (e) => {
      e.preventDefault(); if (!pw || busy) return;
      setBusy(true); setErr(null);
      try { await signer.unlock(keyRec.sealed, pw); onUnlocked(); }
      catch (x) { setErr(errorText(x)); } finally { setBusy(false); }
    }}>
      <Input label="Password" type="password" autoComplete="current-password" value={pw} onChange={(v) => { setPw(v); setErr(null); }} isInvalid={!!err} errorMessage={err ?? undefined} autoFocus placeholder="••••••••" />
      <p className="text-caption-1-regular text-text-tertiary">The key is stored on this device, encrypted with your password. It is decrypted only inside this browser tab and locks itself after 15 minutes without signing.</p>
      <Button type="submit" className="h-11 rounded-full" leadingIcon={busy ? undefined : RiLockUnlockLine} disabled={!pw || busy}>{busy ? "Decrypting…" : "Unlock"}</Button>
    </form>
  );
}

function UnlockModal({ onClose }: { onClose(ok: boolean): void }) {
  const w = useWallet();
  return (
    <Modal isOpen onOpenChange={(o) => !o && onClose(false)} size="sm">
      <ModalHeader title="Unlock your SHRINCS key" description="Your key is encrypted in this browser." icon={RiLock2Line} />
      <ModalBody>{w.key && <PasswordForm id="unlock" keyRec={w.key} onUnlocked={() => onClose(true)} />}</ModalBody>
    </Modal>
  );
}

/* ── SHRINCS signing stepper ─────────────────────────────────────────── */

const ORDER: Step[] = ["prepare", "sign", "guardian", "pay", "send", "done"];

function SignModal({ req, onClose }: { req: SignRequest; onClose(sig: string | null): void }) {
  const w = useWallet();
  const [step, setStep] = useState<Step | null>(null);
  const [seen, setSeen] = useState<Step[]>([]);
  const [failedAt, setFailedAt] = useState<Step | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [sig, setSig] = useState<string | null>(null);
  const [selfPay, setSelfPay] = useState<RelayerUnavailable | null>(null);
  const [errKind, setErrKind] = useState<"warn" | "error">("error");
  const running = useRef(false);
  const cfg = w.cfg, guardian = w.guardian, keyRec = w.key;
  const go = async (self = false) => {
    if (running.current) return;
    if (!guardian) { setErr("Your Privy wallet is not connected yet. Wait a moment or log in again."); return; }
    running.current = true; setErr(null); setSeen([]); setFailedAt(null);
    let last: Step | null = null;
    const onStep = (x: Step) => { last = x; setStep(x); setSeen((p) => (p.includes(x) ? p : [...p, x])); };
    try {
      const s = self
        ? await runOwnerActionSelfPaid({ cfg, vault: w.vault!.address, action: req.action, guardian, prior: selfPay?.prior, onStep })
        : await runOwnerAction({ cfg, vault: w.vault!.address, action: req.action, guardian, onStep });
      setSig(s); setSelfPay(null);
    } catch (x) {
      const down = x instanceof RelayerUnavailable;
      if (down) setSelfPay(x);
      setErrKind(down ? "warn" : "error"); setErr(errorText(x)); setFailedAt(last); setStep(null);
    } finally { running.current = false; }
  };
  const busy = step !== null && !sig && !err;
  const items = ORDER.filter((s) => (s !== "guardian" || seen.includes("guardian")) && (s !== "pay" || seen.includes("pay"))).map((s) => ({ id: s, label: STEP_TEXT[s] }));
  const showSteps = busy || !!sig || !!failedAt;
  return (
    <Modal isOpen onOpenChange={(o) => !o && !busy && onClose(sig)} size="sm" isDismissable={!busy}>
      <ModalHeader title={sig ? "Done" : err && errKind === "error" ? "Couldn’t finish" : req.title} description={busy ? "Keep this window open until it’s confirmed." : undefined}
        icon={err && errKind === "error" ? RiErrorWarningLine : RiShieldCheckLine} tone={err && errKind === "error" ? "danger" : "default"} showCloseButton={!busy} />
      <ModalBody>
        <div className="flex flex-col gap-4">
          {sig ? (
            <div className="screen-in flex flex-col items-center gap-3 py-2 text-center">
              <span className="grid size-14 place-items-center rounded-full bg-up-soft text-up"><RiCheckLine className="size-7" /></span>
              <p className="text-title-3-medium text-text-primary">{req.done ?? "Done."}</p>
              <Shield />
            </div>
          ) : (
            <div className="rounded-2xl bg-app-tray px-4 py-1"><div className="divide-y divide-app-line">{req.summary.map((r) => <Row key={r.k} k={r.k} v={r.v} />)}</div></div>
          )}
          {!keyRec ? (
            <Callout tone="warn">This device does not have your SHRINCS key. Restore it with your 24 words first.</Callout>
          ) : !w.unlocked && !sig && !busy ? (
            <PasswordForm id="sign-unlock" keyRec={keyRec} onUnlocked={() => void go()} />
          ) : (
            showSteps && <Steps items={items} current={failedAt ?? step} done={!!sig} failed={!!failedAt} />
          )}
          {err && <Callout tone={errKind}>{err}</Callout>}
          {selfPay && !sig && !busy && guardian && (
            <p className="text-caption-1-regular text-text-secondary" data-testid="selfpay-note">
              You can do it now with your Privy wallet <span className="mono">{short(guardian.address)}</span> paying the network fee:
              about 0.00001–0.00005 SOL{req.action.kind === "withdraw_spl" ? ", plus ~0.002 SOL if the recipient has no account for this token yet" : ""}. A small deposit is also held for a few seconds and comes back when the action runs.
            </p>
          )}
        </div>
      </ModalBody>
      {keyRec && (w.unlocked || sig) && (
        <ModalFooter>
          {sig ? (
            <>
              <Button variant="secondary" leadingIcon={RiExternalLinkLine} onClick={() => window.open(explorer(cfg.network, "tx", sig), "_blank", "noopener")}>View transaction</Button>
              <Button onClick={() => onClose(sig)}>Close</Button>
            </>
          ) : (
            <>
              <Button variant="secondary" onClick={() => onClose(null)} disabled={busy}>Cancel</Button>
              {selfPay && !busy ? (
                <>
                  <Button variant="secondary" onClick={() => void go()}>Retry</Button>
                  <Button leadingIcon={RiWallet3Line} onClick={() => void go(true)}>Pay fee from Privy wallet</Button>
                </>
              ) : (
                <Button leadingIcon={busy ? undefined : RiShieldCheckLine} disabled={busy} onClick={() => void go()}>{busy ? "Working…" : err ? "Try again" : "Sign with SHRINCS"}</Button>
              )}
            </>
          )}
        </ModalFooter>
      )}
    </Modal>
  );
}

export const solText = (l: string | bigint) => `${sol(l)} SOL`;
