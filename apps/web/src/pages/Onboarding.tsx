// First login: create the SHRINCS key (24 words shown once, 3-word check, password) and the
// vault. New device: 24 words + new password restore control of the existing vault.
import { useMemo, useState } from "react";
import { PublicKey } from "@solana/web3.js";
import { Enshrinc, SHAPE_BALANCED } from "../../../../packages/enshrinc-sdk/src/index.ts";
import { api, errorText, type Config, type Me } from "../lib/api.ts";
import { signer } from "../lib/signer.ts";
import { store, type KeyRecord } from "../lib/store.ts";
import { MIN_PASSWORD, unhex } from "../lib/keystore.ts";
import { Button, Field, Notice } from "../ui/kit.tsx";

type Mode = "choose" | "words" | "check" | "password" | "restore";

function pickChecks(): number[] {
  const s = new Set<number>();
  const r = crypto.getRandomValues(new Uint32Array(8));
  for (const x of r) { s.add(x % 24); if (s.size === 3) break; }
  return [...s].sort((a, b) => a - b);
}

export function Onboarding({ cfg, me, guardian, onReady }: { cfg: Config; me: Me; guardian: string | null; onReady(k: KeyRecord, me: Me): void }) {
  const existing = me.vaults[0] ?? null;
  const [mode, setMode] = useState<Mode>(existing ? "restore" : "choose");
  const [words, setWords] = useState<string[]>([]);
  const [checks] = useState(pickChecks);
  const [answers, setAnswers] = useState<string[]>(["", "", ""]);
  const [ack, setAck] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);

  const start = async () => {
    setErr(null); setBusy("Generating your key…");
    try { setWords((await signer.newMnemonic()).split(" ")); setMode("words"); } catch (x) { setErr(errorText(x)); } finally { setBusy(null); }
  };

  /** derive in the worker → seal → create/link the vault → store locally */
  const finish = async (phrase: string, password: string) => {
    if (!guardian) throw new Error("Your Privy Solana wallet is not ready yet. Wait a few seconds and try again.");
    setBusy("Deriving your SHRINCS key…");
    const pk = await signer.fromWords(phrase);
    const P = new Enshrinc(new PublicKey(cfg.programId));
    if (existing && mode === "restore") {
      const mine = me.vaults.find((v) => v.pubkey.toLowerCase() === pk);
      if (!mine) throw new Error("These 24 words belong to a different wallet than the one linked to this login.");
    }
    setBusy("Encrypting it with your password…");
    const sealed = await signer.seal(password);
    setBusy(mode === "restore" ? "Linking your wallet…" : "Creating your wallet on Solana…");
    const g = existing && mode === "restore" ? me.vaults.find((v) => v.pubkey.toLowerCase() === pk)!.guardian : guardian;
    const local = P.vaultPda(unhex(pk), new PublicKey(g), SHAPE_BALANCED).toBase58();
    const r = await api.createVault(pk, g);
    // the deposit address is computed here, never taken from the server on trust
    if (r.address !== local) throw new Error("The server returned an unexpected wallet address. Stopped for your safety.");
    const rec: KeyRecord = { pubkey: pk, vault: r.address, sealed, createdAt: Date.now() };
    await store.putKey(rec);
    const m = await api.me();
    onReady(rec, m);
  };

  const wrap = (f: () => Promise<void>) => async () => {
    setErr(null);
    try { await f(); } catch (x) { setErr(errorText(x)); } finally { setBusy(null); }
  };

  if (mode === "choose") return (
    <section className="onb">
      <h1>Create your quantum-safe wallet</h1>
      <p className="lead">Your Enshrinc wallet obeys one key: a SHRINCS hash-based signature, the scheme Bitcoin is moving to. It is made from 24 words, right here in your browser, and never leaves it.</p>
      <ul className="ticks">
        <li>Withdrawals and transfers need a SHRINCS signature made on this device.</li>
        <li>Session keys can trade inside the wallet but can never withdraw.</li>
        <li>Your Privy login only identifies you. Money never moves through it.</li>
      </ul>
      {err && <Notice kind="error">{err}</Notice>}
      <div className="row">
        <Button onClick={start} busy={!!busy}>Create quantum wallet</Button>
        <Button kind="ghost" onClick={() => setMode("restore")}>I have 24 words</Button>
      </div>
    </section>
  );

  if (mode === "words") return (
    <section className="onb">
      <h1>Your 24 words</h1>
      <Notice kind="warn"><b>Write these words down on paper, in order.</b> They are shown once. Without them nobody can withdraw from this wallet, not even us. Anyone who has them controls it.</Notice>
      <ol className="words" aria-label="Recovery words">{words.map((w, i) => <li key={i}><span>{i + 1}</span>{w}</li>)}</ol>
      <label className="check"><input type="checkbox" checked={ack} onChange={(e) => setAck(e.target.checked)} /> I wrote down all 24 words and stored them safely.</label>
      <div className="row end"><Button disabled={!ack} onClick={() => setMode("check")}>Continue</Button></div>
    </section>
  );

  if (mode === "check") {
    const ok = checks.every((c, i) => answers[i].trim().toLowerCase() === words[c]);
    return (
      <section className="onb">
        <h1>Check your words</h1>
        <p className="muted">Type these words from your paper copy.</p>
        <div className="grid3">
          {checks.map((c, i) => (
            <Field key={c} label={`Word #${c + 1}`}>
              <input autoComplete="off" autoCapitalize="none" spellCheck={false} value={answers[i]} onChange={(e) => setAnswers((a) => a.map((x, j) => (j === i ? e.target.value : x)))} />
            </Field>
          ))}
        </div>
        {answers.every((a) => a.trim()) && !ok && <Notice kind="error">At least one word does not match. Check your paper copy.</Notice>}
        <div className="row end">
          <Button kind="ghost" onClick={() => setMode("words")}>Back to words</Button>
          <Button disabled={!ok} onClick={() => setMode("password")}>Continue</Button>
        </div>
      </section>
    );
  }

  return <PasswordStep
    restore={mode === "restore"} existing={!!existing} busy={busy} err={err}
    onBack={mode === "restore" && existing ? undefined : () => { setWords([]); setMode("choose"); }}
    onNew={mode === "restore" && existing ? () => setMode("choose") : undefined}
    onSubmit={(phrase, pw) => wrap(() => finish(phrase ?? words.join(" "), pw))()}
  />;
}

function PasswordStep({ restore, existing, busy, err, onBack, onNew, onSubmit }: {
  restore: boolean; existing: boolean; busy: string | null; err: string | null; onBack?: () => void; onNew?: () => void; onSubmit(phrase: string | null, pw: string): void;
}) {
  const [phrase, setPhrase] = useState("");
  const [pw, setPw] = useState("");
  const [pw2, setPw2] = useState("");
  const count = useMemo(() => phrase.trim().split(/\s+/).filter(Boolean).length, [phrase]);
  const valid = pw.length >= MIN_PASSWORD && pw === pw2 && (!restore || count === 24);
  return (
    <form className="onb" onSubmit={(e) => { e.preventDefault(); if (valid) onSubmit(restore ? phrase : null, pw); }}>
      <h1>{restore ? "Restore with your 24 words" : "Protect the key on this device"}</h1>
      {restore && (
        <>
          <p className="muted">{existing ? "This login already has an Enshrinc wallet. Enter its 24 words to control it from this device." : "Enter the 24 words of your Enshrinc wallet."}</p>
          <Field label="24 words" hint={`${count}/24 words`}>
            <textarea rows={4} autoComplete="off" autoCapitalize="none" spellCheck={false} value={phrase} onChange={(e) => setPhrase(e.target.value)} placeholder="word1 word2 word3 …" />
          </Field>
        </>
      )}
      <p className="muted">The key is stored in this browser encrypted with this password (Argon2id + AES-GCM). You will enter it to sign withdrawals and key changes. If you forget it, restore with your 24 words.</p>
      <div className="grid2">
        <Field label="Password" hint={`At least ${MIN_PASSWORD} characters`}><input type="password" autoComplete="new-password" value={pw} onChange={(e) => setPw(e.target.value)} /></Field>
        <Field label="Repeat password"><input type="password" autoComplete="new-password" value={pw2} onChange={(e) => setPw2(e.target.value)} /></Field>
      </div>
      {pw2 && pw !== pw2 && <Notice kind="error">Passwords do not match.</Notice>}
      {err && <Notice kind="error">{err}</Notice>}
      {busy && <Notice>{busy}</Notice>}
      <div className="row end">
        {onBack && <Button type="button" kind="ghost" onClick={onBack} disabled={!!busy}>Back</Button>}
        <Button type="submit" disabled={!valid} busy={!!busy}>{restore ? "Restore wallet" : "Create wallet"}</Button>
      </div>
      {onNew && <p className="muted small">Lost the words? Funds in the old wallet cannot be moved without them. You can <button type="button" className="link" onClick={onNew}>create a new wallet</button> for this login.</p>}
    </form>
  );
}
