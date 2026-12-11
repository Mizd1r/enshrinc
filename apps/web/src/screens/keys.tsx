/* Session keys: list with live limits, tier limit, New key wizard with presets, Import key, Show /
   copy key, Revoke with SHRINCS, Quick revoke with the Privy guardian. */
import { lazy, Suspense, useEffect, useState } from "react";
import {
  RiAddLine, RiAlarmWarningLine, RiCheckLine, RiCloseCircleLine, RiDownload2Line, RiExternalLinkLine, RiEyeLine, RiEyeOffLine, RiFileCopyLine, RiFlashlightLine,
  RiKey2Line, RiSettings3Line, RiShieldCheckLine, RiShieldFlashLine, RiTimeLine,
} from "@remixicon/react";
import { cx } from "@/utils/cx";
import { Button } from "@/components/base/buttons/button";
import { Modal, ModalBody, ModalFooter, ModalHeader } from "@/components/base/modal/modal";
import { Input } from "@/components/base/input/input";
import { Switch } from "@/components/base/switch/switch";
import { Meter } from "@/components/base/meter/meter";
import { Checkbox } from "@/components/base/checkbox/checkbox";
import { Chip } from "@/components/base/badges/chip";
import { Skeleton } from "@/components/base/skeleton/skeleton";
import { toast } from "@/components/base/toast/toast";
import { useWallet } from "../lib/wallet.tsx";
import { api, errorText, type RulesJson, type Session } from "../lib/api.ts";
import { sessionKeys } from "../lib/sessions.ts";
import { checkGuardianRevoke } from "../lib/txcheck.ts";
import { unsignedTx } from "../lib/actions.ts";
import { b64 } from "../lib/keystore.ts";
import { explorer, isAddress, short, sol, toBase, until, USDC_MINT } from "../lib/format.ts";
import { go } from "../lib/router.ts";
import { useTokens } from "../lib/tokens.ts";
import { useSessions, ROUTE_BITS, routeList } from "../lib/useSessions.ts";
import { Callout, CopyText, Empty, PageHead, Panel, Row, Tray, copy } from "../ui/kit.tsx";
const TrustedKeys = lazy(() => import("./orders.tsx").then((m) => ({ default: m.TrustedKeys })));

const isSafe = (s: Session) => s.rules.mode === "allowlist";

function KeyCard({ s, label, local, tokens, onRevoke, busy }: { s: Session; label: string | null; local: boolean; tokens: Record<string, { symbol: string }>; onRevoke(): void; busy: boolean }) {
  const w = useWallet();
  const [secret, setSecret] = useState<string | null>(null);
  const [shown, setShown] = useState(false);
  const daily = BigInt(s.rules.dailyLamports), left = BigInt(s.dailyLeftLamports);
  const used = daily - left;
  const pct = daily > 0n ? Number((used * 100n) / daily) : 0;
  const reveal = async () => {
    if (secret) { setShown((x) => !x); return; }
    try { setSecret(await sessionKeys.export(s.key, w.vault!.address)); setShown(true); } catch (e) { toast.error("Couldn’t read the key", { description: errorText(e) }); }
  };
  const copyKey = async () => {
    try { const k = secret ?? (await sessionKeys.export(s.key, w.vault!.address)); setSecret(k); copy(k, "Session key"); } catch (e) { toast.error("Couldn’t read the key", { description: errorText(e) }); }
  };
  return (
    <Tray className="key flex flex-col gap-3">
      <div className="rounded-[22px] bg-app-tile p-5">
        <div className="flex items-start gap-3">
          <span className={cx("grid size-12 shrink-0 place-items-center rounded-full", isSafe(s) ? "bg-up-soft text-up" : "bg-accent-100 text-accent-700")}>
            {isSafe(s) ? <RiShieldCheckLine className="size-6" /> : <RiFlashlightLine className="size-6" />}
          </span>
          <div className="min-w-0 flex-1">
            <p className="flex min-w-0 items-center gap-2 text-[22px] leading-7 text-text-primary"><span className="truncate">{label ?? "Session key"}</span> <Chip variant="subtle" color={isSafe(s) ? "lime" : "purple"}>{isSafe(s) ? "Allow-list" : "Any token"}</Chip></p>
            <p className="mt-0.5 flex items-center gap-1.5 text-body-regular text-text-secondary"><RiTimeLine className="size-4" />{s.expired ? "Expired" : `Expires: ${until(s.rules.expiresAt)}`}</p>
          </div>
          {s.expired
            ? <span className="flex items-center gap-1.5 rounded-full bg-down-soft px-2.5 py-1 text-caption-1-semibold text-down">Expired</span>
            : <span className="flex items-center gap-1.5 rounded-full bg-up-soft px-2.5 py-1 text-caption-1-semibold text-up"><span className="size-1.5 rounded-full bg-up" />Active</span>}
        </div>
        {!local && <Callout tone="warn" className="mt-4">Not on this device. It trades only where it was created or imported.</Callout>}
        <div className="mt-5">
          <div className="mb-1.5 flex justify-between text-body-regular"><span className="text-text-secondary">Used today</span><span className="num text-text-primary">{sol(used, 2)} / {sol(daily, 2)} SOL</span></div>
          <Meter aria-label="Daily limit used" value={pct} tone={pct > 80 ? "warning" : "accent"} variant="dashes" />
        </div>
        <div className="mt-4 divide-y divide-app-line">
          <Row k="Tokens" v={s.rules.mode === "any" ? "Any token" : s.rules.mints.map((m) => tokens[m]?.symbol ?? short(m)).join(", ") || "None"} />
          <Row k="Routes" v={<span className="flex justify-end gap-1">{routeList(s.rules.routes).map((r) => <Chip key={r} variant="subtle" color="neutral">{r}</Chip>)}</span>} />
          <Row k="Per trade" v={`${sol(s.rules.perTradeLamports)} SOL`} />
          <Row k="Daily limit" v={<>{sol(s.rules.dailyLamports)} SOL · <b className="font-medium">{sol(s.dailyLeftLamports)} left today</b></>} />
          <Row k="Max slippage" v={`${(s.rules.maxSlippageBps / 100).toFixed(2)}%`} />
          <Row k="Used" v={`${s.trades} trades · ${sol(s.volumeLamports)} SOL volume`} />
          <Row k="Public key" v={<CopyText value={s.key} what="Public key" label={<span className="mono">{short(s.key, 5)}</span>} />} />
        </div>
        {local && (
          <div className="mt-3 rounded-2xl bg-app-tray p-3">
            <div className="flex items-center justify-between gap-2">
              <span className="text-caption-1-medium text-text-secondary">Key (base58) · import on another device</span>
              <button type="button" onClick={() => void reveal()} className="inline-flex shrink-0 items-center gap-1 text-caption-1-semibold text-accent-600">{shown ? <RiEyeOffLine className="size-4" /> : <RiEyeLine className="size-4" />}{shown ? "Hide" : "Reveal key"}</button>
            </div>
            <p className={cx("secret mono mt-1.5 break-all text-body-2-regular text-text-primary transition-[filter] duration-300", !shown && "select-none blur-[5px]")} aria-hidden={!shown}>{shown && secret ? secret : "•".repeat(88)}</p>
            <p className="mt-1.5 text-caption-1-regular text-text-tertiary">Anyone with this key can trade inside your limits until you revoke it. It can’t withdraw.</p>
          </div>
        )}
      </div>
      <div className={cx("grid gap-2", local ? "grid-cols-3" : "grid-cols-2")}>
        <Button variant="secondary" className="h-12 rounded-full" leadingIcon={RiCloseCircleLine} disabled={!w.key || busy} title={!w.key ? "Revoking with SHRINCS needs the key on this device. Use Quick revoke (Privy)." : undefined} onClick={onRevoke}>Revoke</Button>
        {local && <Button variant="secondary" className="h-12 rounded-full" leadingIcon={RiFileCopyLine} onClick={() => void copyKey()}>Copy key</Button>}
        <Button variant="secondary" className="h-12 rounded-full" leadingIcon={RiExternalLinkLine} onClick={() => window.open(explorer(w.cfg.network, "account", s.address), "_blank", "noopener")}>Solscan</Button>
      </div>
    </Tray>
  );
}

/* ── New key wizard ───────────────────────────────────────────────────── */

type Preset = "Safe" | "Degen" | "Custom";
interface Draft { label: string; any: boolean; mints: string[]; routes: number; slip: string; per: string; daily: string; days: string }
const PRESETS: Record<Preset, { icon: typeof RiKey2Line; text: string; d: Omit<Draft, "label"> }> = {
  Safe: { icon: RiShieldCheckLine, text: "Only SOL ↔ USDC through Jupiter. A stolen key can’t buy anything else.", d: { any: false, mints: [USDC_MINT], routes: ROUTE_BITS.jupiter, slip: "1", per: "1", daily: "5", days: "30" } },
  Degen: { icon: RiFlashlightLine, text: "Any pump.fun token, with a hard cap per trade and per day.", d: { any: true, mints: [], routes: 7, slip: "15", per: "0.5", daily: "2", days: "7" } },
  Custom: { icon: RiSettings3Line, text: "Pick tokens, routes, limits and lifetime yourself.", d: { any: false, mints: [], routes: 7, slip: "5", per: "1", daily: "5", days: "7" } },
};

function NewKeyModal({ onClose, onDone }: { onClose(): void; onDone(): void }) {
  const w = useWallet();
  const allowed = (w.cfg.routes.jupiter ? 1 : 0) | (w.cfg.routes.pumpfun ? 2 : 0) | (w.cfg.routes.pumpswap ? 4 : 0);
  const [step, setStep] = useState(0);
  const [preset, setPreset] = useState<Preset>("Safe");
  const [d, setD] = useState<Draft>({ label: "Safe", ...PRESETS.Safe.d });
  const [mintInput, setMintInput] = useState("");
  const tokens = useTokens(d.mints);
  const choose = (p: Preset) => { setPreset(p); setD({ label: p === "Custom" ? "My key" : p, ...PRESETS[p].d }); };
  const set = (patch: Partial<Draft>) => setD((x) => ({ ...x, ...patch }));

  let err: string | null = null;
  let rules: RulesJson | null = null;
  try {
    const per = toBase(d.per, 9), day = toBase(d.daily, 9);
    const slip = Math.round(Number(d.slip) * 100);
    const days = Number(d.days);
    if (per <= 0n || day <= 0n) throw new Error("Limits must be above 0");
    if (per > day) throw new Error("Per-trade limit cannot be above the daily limit");
    if (!(slip >= 1 && slip <= 5000)) throw new Error("Slippage must be between 0.01% and 50%");
    if (!(days > 0 && days <= 365)) throw new Error("Lifetime must be 1 to 365 days");
    if (!d.any && d.mints.length === 0) throw new Error("Add at least one token, or allow any token");
    const routes = d.routes & allowed;
    if (!routes) throw new Error("Pick at least one route that is enabled");
    rules = { mode: d.any ? "any" : "allowlist", routes, maxSlippageBps: slip, perTradeLamports: per.toString(), dailyLamports: day.toString(), expiresAt: Math.floor(Date.now() / 1000 + days * 86400), mints: d.any ? [] : d.mints };
  } catch (e) { err = (e as Error).message; }

  const create = async () => {
    const r = rules!;
    const label = d.label.trim() || "Session key";
    const pub = await sessionKeys.create(w.vault!.address, label);
    onClose();
    const sig = await w.sign({
      title: `Create “${label}”`, action: { kind: "create_session", key: pub, rules: r }, done: "Key created. You can trade with it in the terminal.",
      summary: [
        { k: "Key", v: <span className="mono">{short(pub, 6)}</span> },
        { k: "Tokens", v: r.mode === "any" ? "Any token" : r.mints.map((m) => tokens[m]?.symbol ?? short(m)).join(", ") },
        { k: "Limits", v: `${sol(r.perTradeLamports)} / trade · ${sol(r.dailyLamports)} / day SOL` },
        { k: "Slippage", v: `up to ${(r.maxSlippageBps / 100).toFixed(2)}%` },
        { k: "Expires", v: new Date(r.expiresAt * 1000).toLocaleDateString() },
      ],
    });
    if (!sig) await sessionKeys.forget(pub); // never registered: drop the local copy
    onDone();
  };
  const addMint = () => { const m = mintInput.trim(); if (isAddress(m) && !d.mints.includes(m) && d.mints.length < 8) { set({ mints: [...d.mints, m] }); setMintInput(""); } };

  return (
    <Modal isOpen onOpenChange={(o) => !o && onClose()} size="lg">
      <ModalHeader title={["New session key", "Rules", "Review & sign"][step]} description={["Start from a preset. You can fine-tune everything next.", "Every rule is stored on-chain and checked on every trade.", "Creating a key is signed with your SHRINCS key, like a withdrawal."][step]} icon={RiKey2Line} />
      <ModalBody>
        <div className="mb-5 flex gap-1.5" aria-hidden>{[0, 1, 2].map((i) => <span key={i} className={cx("h-1 flex-1 rounded-full transition-colors duration-300", i <= step ? "bg-accent-500" : "bg-app-tray")} />)}</div>
        {step === 0 && (
          <div role="radiogroup" aria-label="Preset" className="grid gap-3 sm:grid-cols-3">
            {(Object.keys(PRESETS) as Preset[]).map((k) => {
              const q = PRESETS[k], on = preset === k;
              return (
                <button type="button" key={k} role="radio" aria-checked={on} onClick={() => choose(k)}
                  className={cx("flex flex-col gap-3 rounded-3xl border-2 p-4 text-left transition-colors duration-150", on ? "border-accent-500 bg-accent-50" : "border-transparent bg-app-tray hover:bg-background-secondary-hover")}>
                  <span className="flex items-center justify-between">
                    <span className={cx("grid size-11 place-items-center rounded-full", k === "Safe" ? "bg-up-soft text-up" : k === "Degen" ? "bg-accent-100 text-accent-700" : "bg-app-tile text-foreground-icon-primary")}><q.icon className="size-5" /></span>
                    {on && <span className="grid size-6 place-items-center rounded-full bg-accent-500 text-white"><RiCheckLine className="size-4" /></span>}
                  </span>
                  <span className="text-title-3-medium text-text-primary">{k}</span>
                  <span className="text-body-regular text-text-secondary">{q.text}</span>
                  <span className="num mt-auto text-caption-1-medium text-text-tertiary">{q.d.per} SOL / trade · {q.d.daily} SOL / day</span>
                </button>
              );
            })}
          </div>
        )}
        {step === 1 && (
          <div className="flex flex-col gap-4">
            <Input label="Name" value={d.label} onChange={(v) => set({ label: v.slice(0, 32) })} />
            <div className="flex items-center justify-between gap-3 rounded-2xl bg-app-tray p-3">
              <div><p className="text-body-medium text-text-primary">Any token</p><p className="text-caption-1-regular text-text-secondary">Otherwise only the tokens you list (max 8).</p></div>
              <Switch isSelected={d.any} onChange={(v) => set({ any: v })} aria-label="Any token" />
            </div>
            {d.any ? (
              <div className="flex gap-2.5 rounded-2xl bg-warn-soft p-3 text-body-regular text-warn"><RiAlarmWarningLine className="mt-0.5 size-5 shrink-0" /><span>With “any token”, a thief holding this key could buy a worthless token at a bad price. The on-chain limits cap that: at most <b className="font-semibold">{d.daily || "?"} SOL per day</b>, and it can never withdraw.</span></div>
            ) : (
              <div>
                <div className="mb-2 flex flex-wrap gap-1.5">{d.mints.map((m) => <span key={m} className="inline-flex items-center gap-1 rounded-full bg-app-tray py-1 pl-3 pr-1 text-body-medium text-text-primary">{tokens[m]?.symbol ?? short(m)}<button type="button" aria-label={`Remove ${tokens[m]?.symbol ?? m}`} className="grid size-5 place-items-center rounded-full hover:bg-background-primary-hover" onClick={() => set({ mints: d.mints.filter((x) => x !== m) })}>×</button></span>)}</div>
                <div className="flex items-end gap-2">
                  <Input className="flex-1" label="Allowed tokens (max 8)" placeholder="Token mint address" value={mintInput} onChange={setMintInput} inputDir="ltr" spellCheck="false"
                    isInvalid={!!mintInput.trim() && !isAddress(mintInput.trim())} errorMessage="Not a valid mint address" hint="Paste a token mint address and press Add." />
                  <Button variant="secondary" className="mb-[22px] h-10" disabled={!isAddress(mintInput.trim()) || d.mints.length >= 8 || d.mints.includes(mintInput.trim())} onClick={addMint}>Add</Button>
                </div>
              </div>
            )}
            <div>
              <p className="mb-2 text-body-medium text-text-primary">Routes</p>
              <div className="flex flex-wrap gap-4">
                {([["pumpfun", "pump.fun curve"], ["pumpswap", "PumpSwap"], ["jupiter", "Jupiter"]] as const).map(([k, l]) => (
                  <Checkbox key={k} isDisabled={!w.cfg.routes[k]} isSelected={!!(d.routes & ROUTE_BITS[k]) && w.cfg.routes[k]} onChange={(v) => set({ routes: v ? d.routes | ROUTE_BITS[k] : d.routes & ~ROUTE_BITS[k] })}>{l}{!w.cfg.routes[k] && " (not live yet)"}</Checkbox>
                ))}
              </div>
            </div>
            <div className="grid grid-cols-2 gap-3">
              <Input label="Per-trade limit (SOL)" value={d.per} onChange={(v) => set({ per: v })} inputMode="decimal" />
              <Input label="Daily limit (SOL)" value={d.daily} onChange={(v) => set({ daily: v })} inputMode="decimal" />
              <Input label="Max slippage (%)" value={d.slip} onChange={(v) => set({ slip: v })} inputMode="decimal" />
              <Input label="Lifetime (days)" value={d.days} onChange={(v) => set({ days: v })} inputMode="numeric" />
            </div>
            {err && <Callout tone="error">{err}</Callout>}
          </div>
        )}
        {step === 2 && rules && (
          <div className="rounded-2xl bg-app-tray px-4 py-1">
            <div className="divide-y divide-app-line">
              <Row k="Name" v={d.label || "Session key"} /><Row k="Preset" v={preset} />
              <Row k="Tokens" v={rules.mode === "any" ? "Any token" : rules.mints.map((m) => tokens[m]?.symbol ?? short(m)).join(", ")} />
              <Row k="Routes" v={routeList(rules.routes).join(", ")} />
              <Row k="Per trade" v={`${sol(rules.perTradeLamports)} SOL`} /><Row k="Daily limit" v={`${sol(rules.dailyLamports)} SOL`} />
              <Row k="Max slippage" v={`${(rules.maxSlippageBps / 100).toFixed(2)}%`} /><Row k="Expires" v={new Date(rules.expiresAt * 1000).toLocaleDateString()} />
              <Row k="Can withdraw" v={<span className="text-up">Never</span>} />
            </div>
          </div>
        )}
        {step === 0 && d.any && <p className="mt-4 text-body-regular text-text-secondary">Worst case if this key leaks: at most {d.daily} SOL per day, and it can never withdraw.</p>}
      </ModalBody>
      <ModalFooter>
        {step > 0 ? <Button variant="secondary" onClick={() => setStep((s) => s - 1)}>Back</Button> : <Button variant="secondary" onClick={onClose}>Cancel</Button>}
        {step < 2 ? <Button disabled={step === 1 && !rules} onClick={() => setStep((s) => (s === 0 && rules ? 2 : s + 1))}>{step === 0 ? "Continue" : "Review"}</Button> : (
          <Button leadingIcon={RiShieldCheckLine} disabled={!rules} onClick={() => void create()}>Review &amp; sign</Button>
        )}
        {step === 0 && <Button variant="ghost" onClick={() => setStep(1)}>Edit rules</Button>}
      </ModalFooter>
    </Modal>
  );
}

function ImportModal({ onClose, onDone }: { onClose(): void; onDone(): void }) {
  const w = useWallet();
  const [v, setV] = useState("");
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const submit = async () => {
    setBusy(true); setErr(null);
    try { await sessionKeys.import(w.vault!.address, v); toast.success("Key imported", { description: "It trades from this device now." }); onDone(); onClose(); }
    catch (e) { setErr(errorText(e)); } finally { setBusy(false); }
  };
  return (
    <Modal isOpen onOpenChange={(o) => !o && onClose()} size="sm">
      <ModalHeader title="Import key" description="Trade from this device with a key you created elsewhere. It only works if it’s registered on this wallet." icon={RiDownload2Line} />
      <ModalBody>
        <form id="import-key" onSubmit={(e) => { e.preventDefault(); if (v) void submit(); }}>
          <Input label="Key (base58)" type="password" value={v} onChange={(x) => { setV(x); setErr(null); }} isInvalid={!!err} errorMessage={err ?? undefined} inputDir="ltr" placeholder="Paste key" autoComplete="off" />
        </form>
      </ModalBody>
      <ModalFooter><Button variant="secondary" onClick={onClose}>Cancel</Button><Button type="submit" form="import-key" disabled={!v || busy}>{busy ? "Importing…" : "Import"}</Button></ModalFooter>
    </Modal>
  );
}

function QuickRevokeModal({ keys, labels, onClose, onDone }: { keys: Session[]; labels: Record<string, string>; onClose(): void; onDone(): void }) {
  const w = useWallet();
  const [pick, setPick] = useState(keys[0]?.key ?? "");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const revoke = async () => {
    if (!w.guardian) { setErr("Your Privy wallet is not connected yet. Wait a moment or log in again."); return; }
    setBusy(true); setErr(null);
    try {
      const { tx } = await api.revokeGuardian(w.vault!.address, pick);
      const bytes = checkGuardianRevoke(tx.message, { relayer: w.cfg.relayer, guardian: w.guardian.address, programId: w.cfg.programId });
      const signed = await w.guardian.signTransaction(unsignedTx(bytes));
      const r = await api.submit(tx.id, { signedTx: b64(signed) });
      await sessionKeys.forget(pick);
      toast.success("Key revoked with your Privy wallet.", { description: "It can’t trade anymore.", actions: [{ label: "View transaction", onClick: () => window.open(explorer(w.cfg.network, "tx", r.signature), "_blank", "noopener") }] });
      onDone(); onClose();
    } catch (e) { setErr(errorText(e)); } finally { setBusy(false); }
  };
  return (
    <Modal isOpen onOpenChange={(o) => !o && !busy && onClose()} size="sm" isDismissable={!busy}>
      <ModalHeader title="Quick revoke (Privy)" description="Emergency stop when your SHRINCS key isn’t at hand. Your Privy guardian can only revoke keys, nothing else." icon={RiShieldFlashLine} tone="danger" showCloseButton={!busy} />
      <ModalBody>
        {keys.length === 0 ? <p className="text-body-regular text-text-secondary">No active keys to revoke.</p> : (
          <div role="radiogroup" aria-label="Key to revoke" className="flex flex-col gap-2">
            {keys.map((k) => (
              <button type="button" role="radio" aria-checked={pick === k.key} key={k.key} onClick={() => setPick(k.key)} className={cx("flex items-center justify-between gap-3 rounded-2xl border-2 p-3 text-left", pick === k.key ? "border-down bg-down-soft" : "border-transparent bg-app-tray")}>
                <span className="truncate text-body-medium text-text-primary">{labels[k.key] ?? "Session key"}</span><span className="mono shrink-0 text-caption-1-regular text-text-tertiary">{short(k.key, 4)}</span>
              </button>
            ))}
          </div>
        )}
        {err && <Callout tone="error" className="mt-3">{err}</Callout>}
      </ModalBody>
      <ModalFooter><Button variant="secondary" onClick={onClose} disabled={busy}>Cancel</Button><Button variant="danger" disabled={!pick || busy} onClick={() => void revoke()}>{busy ? "Revoking…" : "Sign with Privy & revoke"}</Button></ModalFooter>
    </Modal>
  );
}

export default function Keys() {
  const w = useWallet();
  const { items, local, err, reload } = useSessions();
  const [modal, setModal] = useState<"new" | "import" | "revoke" | null>(() => (new URLSearchParams(location.search).has("import") ? "import" : null));
  const [busy, setBusy] = useState<string | null>(null);
  const tokens = useTokens((items ?? []).flatMap((s) => s.rules.mints));
  const active = (items ?? []).filter((s) => !s.expired);
  const max = w.me.tier.tier.maxSessionKeys;
  const full = active.length >= max;
  const labels = Object.fromEntries(local.map((l) => [l.pubkey, l.label]));
  useEffect(() => { if (location.search) history.replaceState(null, "", "/keys"); }, []);

  const revoke = async (s: Session) => {
    setBusy(s.key);
    const sig = await w.sign({ title: `Revoke “${labels[s.key] ?? "Session key"}”`, action: { kind: "revoke_session", key: s.key }, done: "Key revoked.", summary: [{ k: "Key", v: <span className="mono">{short(s.key, 6)}</span> }, { k: "Effect", v: "Stops working immediately" }] });
    if (sig) { await sessionKeys.forget(s.key); await reload(); }
    setBusy(null);
  };
  const newTitle = !w.key ? "Creating a key is signed with your SHRINCS key: restore it on this device first" : full ? `${w.me.tier.tier.name} allows ${max} active key${max === 1 ? "" : "s"}` : undefined;

  return (
    <div className="screen-in">
      <PageHead title="Session keys" sub="Fast keys that trade inside your wallet and can never withdraw."
        right={
          <div className="flex flex-wrap gap-2">
            <Button variant="secondary" className="h-12 rounded-full px-4" leadingIcon={RiShieldFlashLine} disabled={active.length === 0} onClick={() => setModal("revoke")}>Quick revoke (Privy)</Button>
            <Button variant="secondary" className="h-12 rounded-full px-4" leadingIcon={RiDownload2Line} onClick={() => setModal("import")}>Import key</Button>
            <Button className="h-12 rounded-full px-5" leadingIcon={RiAddLine} disabled={full || !w.key} title={newTitle} onClick={() => setModal("new")}>New key</Button>
          </div>
        } />
      <Panel>
        <div className="mb-4 flex flex-wrap items-center gap-3 rounded-[24px] bg-app-tray px-5 py-4">
          <span className="text-headline-regular text-text-primary"><span className="num">{active.length} of {max}</span> active key{max === 1 ? "" : "s"} on {w.me.tier.tier.name}</span>
          <div className="w-40"><Meter aria-label="Keys used" value={max ? (active.length / max) * 100 : 0} tone={full ? "warning" : "accent"} /></div>
          {full && <button type="button" onClick={() => go("/tier")} className="ml-auto text-body-medium text-accent-600 hover:text-accent-700">Need more keys? See tiers →</button>}
        </div>
        <p className="mb-4 px-1 text-body-regular text-text-secondary">A session key trades inside your wallet under the rules you sign with SHRINCS. It holds 0 SOL, Enshrinc pays network fees, and it can never withdraw, create keys or change rules.</p>
        {err && <Callout tone="error" className="mb-4">{err}</Callout>}
        {!!w.cfg.features.orders && <Suspense fallback={null}><div className="mb-4"><TrustedKeys /></div></Suspense>}
        {!items ? <Skeleton className="h-[420px] rounded-[28px]" /> : items.length === 0 ? (
          <Tray><div className="rounded-[20px] bg-app-tile"><Empty icon={RiKey2Line} title="No session keys yet" text="Create one to trade without signing every trade. Pick Safe if you only swap SOL and USDC." action={<Button leadingIcon={RiAddLine} disabled={!w.key} title={newTitle} onClick={() => setModal("new")}>New key</Button>} /></div></Tray>
        ) : (
          <div className="keys grid gap-4 lg:grid-cols-2 xl:grid-cols-3">
            {items.map((s) => <KeyCard key={s.key} s={s} label={labels[s.key] ?? null} local={!!labels[s.key]} tokens={tokens} busy={busy === s.key} onRevoke={() => void revoke(s)} />)}
            {!full && w.key && (
              <button type="button" onClick={() => setModal("new")} className="flex min-h-[320px] flex-col items-center justify-center gap-3 rounded-[28px] border-2 border-dashed border-app-line text-text-secondary transition-colors duration-150 hover:border-accent-300 hover:text-accent-600">
                <span className="grid size-14 place-items-center rounded-full bg-app-tray"><RiAddLine className="size-7" /></span>
                <span className="text-headline-medium">New key</span>
                <span className="text-body-regular">Safe or Degen in two taps</span>
              </button>
            )}
          </div>
        )}
      </Panel>
      {modal === "new" && <NewKeyModal onClose={() => setModal(null)} onDone={() => void reload()} />}
      {modal === "import" && <ImportModal onClose={() => setModal(null)} onDone={() => void reload()} />}
      {modal === "revoke" && <QuickRevokeModal keys={active} labels={labels} onClose={() => setModal(null)} onDone={() => void reload()} />}
    </div>
  );
}
