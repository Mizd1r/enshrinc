/* First login: create the SHRINCS key (24 words shown once, 3-word check, password) and the vault,
   then the "secured by SHRINCS" moment. New device: 24 words + a new password restore control of
   the existing vault. */
import { useMemo, useState } from "react";
import { PublicKey } from "@solana/web3.js";
import { RiAlarmWarningLine, RiArrowLeftLine, RiCheckLine, RiExternalLinkLine, RiEyeLine, RiFileCopyLine, RiShieldCheckLine } from "@remixicon/react";
import { cx } from "@/utils/cx";
import { Button } from "@/components/base/buttons/button";
import { Input } from "@/components/base/input/input";
import { Textarea } from "@/components/base/textarea/textarea";
import { Toaster } from "@/components/base/toast/toast";
import { Enshrinc, SHAPE_BALANCED } from "../../../../packages/enshrinc-sdk/src/index.ts";
import { api, errorText, type Config, type Me } from "../lib/api.ts";
import { signer } from "../lib/signer.ts";
import { store, type KeyRecord } from "../lib/store.ts";
import { MIN_PASSWORD, unhex } from "../lib/keystore.ts";
import { explorer } from "../lib/format.ts";
import { useAccount } from "../lib/account.tsx";
import { AuthFrame } from "../ui/frame.tsx";
import { Callout, Mark, Shield, Steps, copy } from "../ui/kit.tsx";
import { Qr } from "../ui/flows.tsx";

type Mode = "choose" | "words" | "check" | "password" | "restore" | "restore-pw" | "creating" | "done";

function pickChecks(): number[] {
  const s = new Set<number>();
  const r = crypto.getRandomValues(new Uint32Array(8));
  for (const x of r) { s.add(x % 24); if (s.size === 3) break; }
  return [...s].sort((a, b) => a - b);
}

function Progress({ n }: { n: number }) {
  return <div className="mb-8 flex gap-1.5" aria-hidden>{[0, 1, 2, 3, 4].map((i) => <span key={i} className={cx("h-1 flex-1 rounded-full transition-colors duration-500", i <= n ? "bg-accent-500" : "bg-app-tray")} />)}</div>;
}

const H1 = ({ children }: { children: React.ReactNode }) => <h1 className="font-display text-[36px] font-semibold leading-[1.1] text-text-primary">{children}</h1>;
const big = "h-14 rounded-full text-[17px]";

const CREATE_STEPS = [
  { id: "derive", label: "Deriving your SHRINCS key in this browser" },
  { id: "seal", label: "Encrypting it with your password" },
  { id: "vault", label: "Creating your wallet on Solana" },
  { id: "done", label: "Confirmed" },
];
const RESTORE_STEPS = [
  { id: "derive", label: "Deriving your SHRINCS key from the 24 words" },
  { id: "seal", label: "Encrypting it with your new password" },
  { id: "vault", label: "Linking your wallet on this device" },
  { id: "done", label: "Confirmed" },
];

export default function Onboarding({ cfg, me, guardian, onReady, onSkip }: { cfg: Config; me: Me; guardian: string | null; onReady(k: KeyRecord, me: Me): void; onSkip?: () => void }) {
  const acc = useAccount();
  const existing = me.vaults[0] ?? null;
  const [mode, setMode] = useState<Mode>(existing ? "restore" : "choose");
  const [restoring, setRestoring] = useState(!!existing);
  const [words, setWords] = useState<string[]>([]);
  const [checks] = useState(pickChecks);
  const [answers, setAnswers] = useState<string[]>(["", "", ""]);
  const [ack, setAck] = useState(false);
  const [phrase, setPhrase] = useState("");
  const [pw, setPw] = useState(""), [pw2, setPw2] = useState("");
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [stage, setStage] = useState<string | null>(null);
  const [result, setResult] = useState<{ rec: KeyRecord; me: Me } | null>(null);
  const count = useMemo(() => phrase.trim().split(/\s+/).filter(Boolean).length, [phrase]);
  const checked = checks.every((c, i) => answers[i].trim().toLowerCase() === words[c]);

  const start = async () => {
    setErr(null); setBusy(true);
    try { setWords((await signer.newMnemonic()).split(" ")); setRestoring(false); setMode("words"); } catch (x) { setErr(errorText(x)); } finally { setBusy(false); }
  };

  /** derive in the worker → seal → create/link the vault → store locally */
  const finish = async () => {
    setErr(null);
    if (!guardian) { setErr("Your Privy Solana wallet is not ready yet. Wait a few seconds and try again."); return; }
    const restore = restoring;
    const prev = restore ? "restore-pw" : "password";
    setMode("creating");
    try {
      setStage("derive");
      const pk = await signer.fromWords(restore ? phrase : words.join(" "));
      const P = new Enshrinc(new PublicKey(cfg.programId));
      const mine = me.vaults.find((v) => v.pubkey.toLowerCase() === pk);
      if (restore && existing && !mine) throw new Error("These 24 words belong to a different wallet than the one linked to this login.");
      setStage("seal");
      const sealed = await signer.seal(pw);
      setStage("vault");
      const g = restore && mine ? mine.guardian : guardian;
      const local = P.vaultPda(unhex(pk), new PublicKey(g), SHAPE_BALANCED).toBase58();
      const r = await api.createVault(pk, g);
      // the deposit address is computed here, never taken from the server on trust
      if (r.address !== local) throw new Error("The server returned an unexpected wallet address. Stopped for your safety.");
      const rec: KeyRecord = { pubkey: pk, vault: r.address, sealed, createdAt: Date.now() };
      await store.putKey(rec);
      const m = await api.me();
      setStage("done");
      setResult({ rec, me: m });
      setMode("done");
    } catch (x) {
      setErr(errorText(x)); setStage(null); setMode(prev);
    }
  };

  const side = (
    <>
      <div className="mb-auto mt-8 grid grid-cols-4 gap-2 opacity-90">
        {Array.from({ length: 24 }, (_, i) => <span key={i} className="rounded-xl bg-white/10 px-3 py-2 font-mono text-caption-1-regular text-white/70 backdrop-blur-sm">{String(i + 1).padStart(2, "0")} ••••••</span>)}
      </div>
      <p className="font-display text-[40px] font-semibold leading-[1.05]">24 words. One key. Nobody else.</p>
      <p className="mt-4 max-w-md text-headline-regular text-white/80">Your SHRINCS key is made from your words right here. It never reaches a server, ours included.</p>
    </>
  );
  const logout = <button type="button" onClick={() => void acc.logout()} className="text-body-medium text-text-secondary hover:text-text-primary">Log out</button>;
  const pwValid = pw.length >= MIN_PASSWORD && pw === pw2;

  return (
    <AuthFrame side={side} top={logout}>
      <div key={mode} className="screen-in">
        {mode === "choose" && (
          <>
            <Progress n={0} />
            <h1 className="font-display text-[40px] font-semibold leading-[1.05] tracking-[-0.02em] text-text-primary">Create your quantum-safe wallet</h1>
            <p className="mt-3 text-headline-regular text-text-secondary">Your wallet obeys one key: a SHRINCS hash-based signature, made from 24 words right here in your browser.</p>
            <ul className="mt-8 flex flex-col gap-3">
              {["Your Privy login only identifies you. Money never moves through it.", "Withdrawals and transfers need a SHRINCS signature made on this device.", "Session keys can trade inside the wallet but can never withdraw."].map((t, i) => (
                <li key={t} className="flex gap-3 rounded-[20px] bg-app-tray p-4 text-headline-regular text-text-primary">
                  <span className="grid size-7 shrink-0 place-items-center rounded-full bg-app-tile text-caption-1-semibold text-accent-700">{i + 1}</span>{t}
                </li>
              ))}
            </ul>
            {err && <Callout tone="error" className="mt-4">{err}</Callout>}
            <div className="mt-8 flex flex-col gap-3 sm:flex-row">
              <Button className={cx(big, "flex-1")} disabled={busy} onClick={() => void start()}>{busy ? "Generating your key…" : "Create quantum wallet"}</Button>
              <Button variant="secondary" className={cx(big, "flex-1")} onClick={() => { setRestoring(true); setErr(null); setMode("restore"); }}>I have 24 words</Button>
            </div>
          </>
        )}

        {mode === "words" && (
          <>
            <Progress n={1} />
            <H1>Your 24 words</H1>
            <p className="mt-2 text-headline-regular text-text-secondary">Write these words down on paper, in order.</p>
            <ol className="words mt-5 grid grid-cols-2 gap-2 sm:grid-cols-4" aria-label="Recovery words">
              {words.map((w, i) => (
                <li key={i} className="flex items-baseline gap-2 rounded-xl bg-app-tray px-3 py-2.5">
                  <span className="num w-5 text-caption-1-regular text-text-tertiary">{i + 1}</span>
                  <span className="word text-body-medium text-text-primary">{w}</span>
                </li>
              ))}
            </ol>
            <div className="mt-5 flex gap-3 rounded-2xl bg-down-soft p-4 text-body-regular text-down">
              <RiAlarmWarningLine className="mt-0.5 size-5 shrink-0" />
              <span><b className="font-semibold">Without these words nobody can ever withdraw your money</b>, including Enshrinc, and they can’t be recovered. Anyone who has them controls the wallet. Don’t screenshot them and don’t store them online. This is the only time they are shown.</span>
            </div>
            <label className="mt-4 flex cursor-pointer items-center gap-3 text-body-medium text-text-primary">
              <input type="checkbox" className="size-4 accent-[#7c42fa]" checked={ack} onChange={(e) => setAck(e.target.checked)} />I wrote all 24 words on paper
            </label>
            <Button className={cx(big, "mt-6 w-full")} disabled={!ack} onClick={() => setMode("check")}>Continue</Button>
          </>
        )}

        {mode === "check" && (
          <form onSubmit={(e) => { e.preventDefault(); if (checked) setMode("password"); }}>
            <Progress n={2} />
            <H1>Check your words</H1>
            <p className="mt-2 text-headline-regular text-text-secondary">Type these words from your paper copy.</p>
            <div className="mt-6 flex flex-col gap-3">
              {checks.map((c, i) => (
                <Input key={c} label={`Word #${c + 1}`} value={answers[i]} autoComplete="off" spellCheck="false"
                  onChange={(v) => setAnswers((a) => a.map((x, j) => (j === i ? v : x)))} />
              ))}
            </div>
            {answers.every((a) => a.trim()) && !checked && <Callout tone="error" className="mt-3">At least one word does not match. Check your paper copy.</Callout>}
            <div className="mt-6 flex gap-3">
              <Button variant="secondary" className={cx(big, "px-5")} leadingIcon={RiArrowLeftLine} onClick={() => setMode("words")}>Back to words</Button>
              <Button type="submit" className={cx(big, "flex-1")} disabled={!checked}>Continue</Button>
            </div>
          </form>
        )}

        {mode === "restore" && (
          <form onSubmit={(e) => { e.preventDefault(); if (count === 24) { setErr(null); setMode("restore-pw"); } }}>
            <Progress n={1} />
            <H1>Restore with your 24 words</H1>
            <p className="mt-2 text-headline-regular text-text-secondary">{existing ? "This login already has an Enshrinc wallet. Enter its 24 words to control it from this device." : "Enter the 24 words of your Enshrinc wallet. Paste them all at once or type them with spaces."}</p>
            <Textarea label="24 words" value={phrase} onChange={setPhrase} className="mt-6" rows={5} placeholder="word1 word2 word3 …" autoComplete="off" spellCheck="false" />
            <p className={cx("num mt-2 text-caption-1-medium", count === 24 ? "text-up" : "text-text-tertiary")}>{count} / 24 words</p>
            {err && <Callout tone="error" className="mt-3">{err}</Callout>}
            <div className="mt-6 flex gap-3">
              {!existing && <Button variant="secondary" className={cx(big, "px-5")} leadingIcon={RiArrowLeftLine} onClick={() => setMode("choose")}>Back</Button>}
              <Button type="submit" className={cx(big, "flex-1")} disabled={count !== 24}>Continue</Button>
            </div>
            {onSkip && (
              <button type="button" onClick={onSkip} className="mt-8 flex w-full items-center gap-3 rounded-[20px] bg-app-tray p-4 text-left hover:bg-background-secondary-hover">
                <RiEyeLine className="size-5 text-foreground-icon-secondary" />
                <span><span className="block text-body-medium text-text-primary">View balances without signing</span><span className="block text-caption-1-regular text-text-secondary">Opens View only. Restore later from the banner.</span></span>
              </button>
            )}
            {existing && (
              <p className="mt-6 text-caption-1-regular text-text-tertiary">Lost the words? Funds in the old wallet can’t be moved without them. You can <button type="button" className="text-accent-600 underline underline-offset-2" onClick={() => { setRestoring(false); setMode("choose"); }}>create a new wallet</button> for this login.</p>
            )}
          </form>
        )}

        {(mode === "password" || mode === "restore-pw") && (
          <form onSubmit={(e) => { e.preventDefault(); if (pwValid) void finish(); }}>
            <Progress n={3} />
            <H1>Set a device password</H1>
            <p className="mt-2 text-headline-regular text-text-secondary">It encrypts your key in this browser (Argon2id + AES-GCM). You’ll type it to sign. If you forget it, restore with your 24 words.</p>
            <div className="mt-6 flex flex-col gap-3">
              <Input label="Password" type="password" autoComplete="new-password" value={pw} onChange={setPw} hint={`At least ${MIN_PASSWORD} characters.`} />
              <Input label="Repeat password" type="password" autoComplete="new-password" value={pw2} onChange={setPw2} isInvalid={pw2.length > 0 && pw !== pw2} errorMessage="Passwords do not match." />
            </div>
            {err && <Callout tone="error" className="mt-3">{err}</Callout>}
            <div className="mt-6 flex gap-3">
              <Button variant="secondary" className={cx(big, "px-5")} leadingIcon={RiArrowLeftLine} onClick={() => { setErr(null); setMode(mode === "restore-pw" ? "restore" : "check"); }}>Back</Button>
              <Button type="submit" className={cx(big, "flex-1")} disabled={!pwValid}>{mode === "restore-pw" ? "Restore wallet" : "Create wallet"}</Button>
            </div>
          </form>
        )}

        {mode === "creating" && (
          <>
            <Progress n={4} />
            <H1>{restoring ? "Restoring your wallet" : "Creating your wallet"}</H1>
            <p className="mb-6 mt-2 text-headline-regular text-text-secondary">This takes a few seconds. Keep this tab open.</p>
            <Steps items={restoring ? RESTORE_STEPS : CREATE_STEPS} current={stage} done={false} />
          </>
        )}

        {mode === "done" && result && (
          <div className="flex flex-col items-center text-center">
            <div className="pop relative grid size-28 place-items-center rounded-full bg-[radial-gradient(circle_at_30%_25%,#ac7ffb,#5e25e4)] text-white shadow-[0_20px_60px_-10px_rgba(124,66,250,.6)]">
              <Mark className="size-12" />
              <span className="absolute -bottom-1 -right-1 grid size-9 place-items-center rounded-full bg-up text-white ring-4 ring-app-panel"><RiCheckLine className="size-5" /></span>
            </div>
            <h1 className="font-display mt-8 text-[40px] font-semibold leading-[1.05] text-text-primary">{restoring ? "Your wallet is back" : "Your wallet is live"}</h1>
            <Shield className="mt-4" />
            <div className="mt-6 flex w-full items-center gap-4 rounded-[24px] bg-app-tray p-4 text-left">
              <Qr value={result.rec.vault} className="size-24 shrink-0 p-2" />
              <div className="min-w-0">
                <p className="text-caption-1-regular text-text-tertiary">Wallet address</p>
                <p className="mono mt-1 break-all text-body-2-regular text-text-primary">{result.rec.vault}</p>
                <div className="mt-2 flex gap-3 text-body-medium">
                  <button type="button" className="inline-flex items-center gap-1 text-accent-600" onClick={() => copy(result.rec.vault)}><RiFileCopyLine className="size-4" />Copy</button>
                  <a className="inline-flex items-center gap-1 text-accent-600" href={explorer(cfg.network, "account", result.rec.vault)} target="_blank" rel="noopener noreferrer"><RiExternalLinkLine className="size-4" />Solscan</a>
                </div>
              </div>
            </div>
            <Button className={cx(big, "mt-6 w-full")} leadingIcon={RiShieldCheckLine} onClick={() => onReady(result.rec, result.me)}>Open my wallet</Button>
          </div>
        )}
      </div>
      <Toaster />
    </AuthFrame>
  );
}
