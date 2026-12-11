/* Enshrinc Launch (hidden update): launch a pump.fun coin whose creator is this wallet, with rules
   the dev can only tighten; collect creator fees; tighten rules of launched coins. */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Keypair, VersionedMessage, VersionedTransaction } from "@solana/web3.js";
import bs58 from "bs58";
import { RiAlarmWarningLine, RiExternalLinkLine, RiGlobalLine, RiImageAddLine, RiKey2Line, RiLock2Line, RiRocket2Line, RiTelegramLine, RiTwitterXLine } from "@remixicon/react";
import { SegmentedControl, SegmentedControlItem } from "@/components/base/segmented-control/segmented-control";
import { Input } from "@/components/base/input/input";
import { Textarea } from "@/components/base/textarea/textarea";
import { Select, SelectItem } from "@/components/base/select/select";
import { Switch } from "@/components/base/switch/switch";
import { Button } from "@/components/base/buttons/button";
import { Modal, ModalBody, ModalFooter, ModalHeader } from "@/components/base/modal/modal";
import { cx } from "@/utils/cx";
import { Skeleton } from "@/components/base/skeleton/skeleton";
import { toast } from "@/components/base/toast/toast";
import { api, errorText, type MyLaunch } from "../lib/api.ts";
import { useWallet } from "../lib/wallet.tsx";
import { useSessions } from "../lib/useSessions.ts";
import { sessionKeys } from "../lib/sessions.ts";
import { checkLaunch, checkLaunchTighten } from "../lib/txcheck.ts";
import { unsignedTx } from "../lib/actions.ts";
import { b64 } from "../lib/keystore.ts";
import { go } from "../lib/router.ts";
import { explorer, sol, toBase, short } from "../lib/format.ts";
import { Callout, Empty, Mark, PageHead, Panel, Row, Spinner, TokenIcon, Tray } from "../ui/kit.tsx";

const LIMITS: [number, string][] = [[0, "No selling at all"], [10, "0.1% of supply / day"], [25, "0.25% / day"], [50, "0.5% / day"], [100, "1% / day"], [200, "2% / day"], [500, "5% / day"], [10_000, "No limit"]];
const ROUTE_PUMP = 2;
const CREATE_BUDGET = 20_000_000n;

function Enshrined({ className }: { className?: string }) {
  return <span className={`inline-flex items-center gap-1.5 rounded-full bg-app-ink px-3 py-1 text-caption-1-semibold text-app-panel ${className ?? ""}`}><Mark className="size-3.5 text-accent-400" />dev wallet is enshrinc’d</span>;
}

export default function Launch() {
  const w = useWallet();
  const [tab, setTab] = useState("form");
  const [mine, setMine] = useState<{ claimableLamports: string; items: MyLaunch[] } | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const reload = useCallback(() => api.myLaunches(w.vault!.address).then(setMine, (e) => setErr(errorText(e))), [w.vault]);
  useEffect(() => { void reload(); }, [reload]);
  return (
    <div className="screen-in">
      <PageHead title="Enshrinc Launch" sub="Launch a coin on pump.fun where the dev can’t rug: the dev wallet lives under on-chain rules." right={w.cfg.preview ? <span className="rounded-full bg-accent-100 px-3 py-1 text-caption-1-semibold text-accent-700">Admin preview</span> : undefined} />
      <Panel>
        <SegmentedControl aria-label="Launch view" selectedKeys={[tab]} onSelectionChange={(k) => { const v = [...k][0]; if (v) setTab(String(v)); }} className="mb-4">
          <SegmentedControlItem id="form">Launch a coin</SegmentedControlItem>
          <SegmentedControlItem id="mine">My coins{mine && mine.items.length > 0 ? ` (${mine.items.length})` : ""}</SegmentedControlItem>
        </SegmentedControl>
        {err && <Callout tone="error" className="mb-4">{err}</Callout>}
        {tab === "form" ? <LaunchForm onLaunched={() => void reload()} /> : <MyCoins mine={mine} reload={() => void reload()} />}
      </Panel>
    </div>
  );
}

function MyCoins({ mine, reload }: { mine: { claimableLamports: string; items: MyLaunch[] } | null; reload(): void }) {
  const w = useWallet();
  const [busy, setBusy] = useState(false);
  const [edit, setEdit] = useState<MyLaunch | null>(null);
  if (!mine) return <Skeleton className="h-40 rounded-[28px]" />;
  const claim = async () => {
    setBusy(true);
    try {
      const r = await api.launchClaim(w.vault!.address);
      toast.success(`Collected ${sol(r.lamports)} SOL of creator fees.`, { actions: [{ label: "View transaction", onClick: () => window.open(explorer(w.cfg.network, "tx", r.signature), "_blank", "noopener") }] });
      reload(); void w.reloadBalances().catch(() => {});
    } catch (e) { toast.error("Couldn’t collect fees", { description: errorText(e) }); } finally { setBusy(false); }
  };
  return (
    <Tray>
      <div className="mb-4 flex flex-wrap items-center gap-3">
        <span className="text-headline-regular text-text-primary">Creator fees waiting: <b className="num font-medium">{sol(mine.claimableLamports)} SOL</b></span>
        <Button variant="secondary" className="ml-auto h-11 rounded-full px-5" disabled={busy || BigInt(mine.claimableLamports) <= 0n} onClick={() => void claim()}>{busy ? "Collecting…" : "Collect fees"}</Button>
      </div>
      {/* phone: one card per coin, so the actions are never scrolled off-screen */}
      {mine.items.length > 0 && (
        <ul className="flex flex-col gap-3 sm:hidden">
          {mine.items.map((c) => (
            <li key={c.mint} className="rounded-[22px] bg-app-tile p-4">
              <span className="flex items-center gap-3"><TokenIcon src={c.image} mint={c.mint} symbol={c.symbol} size={36} /><span className="min-w-0"><span className="block truncate text-headline-regular text-text-primary">{c.name}</span><span className="block text-caption-1-regular text-text-tertiary">${c.symbol}</span></span></span>
              <div className="mt-3 divide-y divide-app-line">
                <Row k="Daily sell limit" v={c.rules ? `${c.rules.sellBps / 100}% of supply` : "—"} />
                <Row k="Withdrawals" v={c.rules?.noWithdraw ? <span className="inline-flex items-center gap-1"><RiLock2Line className="size-4" />Locked</span> : "Allowed"} />
              </div>
              <div className="mt-3 flex gap-2">
                <a className="inline-flex h-10 flex-1 items-center justify-center gap-1 rounded-full bg-app-tray text-body-medium text-accent-600" href={`/c/${c.mint}`} target="_blank" rel="noopener noreferrer">Public page<RiExternalLinkLine className="size-3.5" /></a>
                <Button variant="secondary" className="h-10 flex-1 rounded-full" disabled={!c.rules} onClick={() => setEdit(c)}>Tighten rules</Button>
              </div>
            </li>
          ))}
        </ul>
      )}
      <div className={cx("overflow-x-auto rounded-[22px] bg-app-tile", mine.items.length > 0 && "hidden sm:block")}>
        {mine.items.length === 0 ? <Empty icon={RiRocket2Line} title="No coins yet." text="Coins you launch from this wallet show up here with their rules." /> : (
          <table className="w-full min-w-[640px] text-left">
            <thead><tr className="border-b border-app-line text-body-regular text-text-secondary"><th className="p-4 font-normal">Coin</th><th className="p-4 font-normal">Daily sell limit</th><th className="p-4 font-normal">Withdrawals</th><th className="p-4" /></tr></thead>
            <tbody>
              {mine.items.map((c) => (
                <tr key={c.mint} className="border-b border-app-line last:border-0">
                  <td className="p-4"><span className="flex items-center gap-3"><TokenIcon src={c.image} mint={c.mint} symbol={c.symbol} size={36} /><span className="min-w-0"><span className="block max-w-[200px] truncate text-headline-regular text-text-primary">{c.name}</span><span className="block text-caption-1-regular text-text-tertiary">${c.symbol}</span></span></span></td>
                  <td className="num p-4 text-text-primary">{c.rules ? `${c.rules.sellBps / 100}% of supply` : "—"}</td>
                  <td className="p-4 text-text-primary">{c.rules?.noWithdraw ? <span className="inline-flex items-center gap-1"><RiLock2Line className="size-4" />Locked</span> : "Allowed"}</td>
                  <td className="p-4 text-right"><span className="inline-flex gap-2"><a className="inline-flex h-8 items-center gap-1 rounded-lg px-2 text-body-medium text-accent-600" href={`/c/${c.mint}`} target="_blank" rel="noopener noreferrer">Public page<RiExternalLinkLine className="size-3.5" /></a><Button size="small" variant="secondary" disabled={!c.rules} onClick={() => setEdit(c)}>Tighten rules</Button></span></td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
      {edit && <Tighten coin={edit} onClose={() => setEdit(null)} onDone={() => { setEdit(null); reload(); }} />}
    </Tray>
  );
}

function Tighten({ coin, onClose, onDone }: { coin: MyLaunch; onClose(): void; onDone(): void }) {
  const w = useWallet();
  const r = coin.rules!;
  const [bps, setBps] = useState(r.sellBps);
  const [lock, setLock] = useState(r.noWithdraw);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const save = async () => {
    if (!w.guardian) { setErr("Your Privy wallet is not connected yet."); return; }
    setBusy(true); setErr(null);
    try {
      const { tx } = await api.launchTighten({ vault: w.vault!.address, mint: coin.mint, sellBps: bps, noWithdraw: lock });
      const bytes = checkLaunchTighten(tx.message, { relayer: w.cfg.relayer, guardian: w.guardian.address, programId: w.cfg.programId, sellBps: bps, noWithdraw: lock });
      const signed = await w.guardian.signTransaction(unsignedTx(bytes));
      await api.submit(tx.id, { signedTx: b64(signed) });
      toast.success("Rules tightened.");
      onDone();
    } catch (e) { setErr(errorText(e)); } finally { setBusy(false); }
  };
  return (
    <Modal isOpen onOpenChange={(o) => !o && !busy && onClose()} size="sm">
      <ModalHeader title={`Tighten $${coin.symbol}`} description="Only stricter than now. Signed with your Privy wallet." icon={RiLock2Line} />
      <ModalBody>
        <div className="flex flex-col gap-4">
          <Select label="Daily sell limit" selectedKey={String(bps)} onSelectionChange={(k) => setBps(Number(k))} triggerClassName="w-full" popoverClassName="w-(--trigger-width)" className="gap-1.5">
            {LIMITS.filter(([v]) => v <= r.sellBps).map(([v, l]) => <SelectItem key={v} id={String(v)} textValue={l}>{l}</SelectItem>)}
          </Select>
          <div className="flex items-center justify-between gap-3 rounded-2xl bg-app-tray p-3">
            <span className="text-body-medium text-text-primary">Lock withdrawals of this coin</span>
            <Switch isSelected={lock} isDisabled={r.noWithdraw} onChange={setLock} aria-label="Lock withdrawals" />
          </div>
          <Callout tone="warn">This is permanent: nobody can undo it, including you.</Callout>
          {err && <Callout tone="error">{err}</Callout>}
        </div>
      </ModalBody>
      <ModalFooter><Button variant="secondary" onClick={onClose} disabled={busy}>Cancel</Button><Button disabled={busy || (bps === r.sellBps && lock === r.noWithdraw)} onClick={() => void save()}>{busy ? "Signing…" : "Sign with Privy wallet"}</Button></ModalFooter>
    </Modal>
  );
}

function LaunchForm({ onLaunched }: { onLaunched(): void }) {
  const w = useWallet();
  const { items, local } = useSessions();
  const usable = useMemo(() => (items ?? []).filter((s) => !s.expired && local.some((l) => l.pubkey === s.key) && (s.rules.routes & ROUTE_PUMP) && s.rules.mode === "any"), [items, local]);
  const [keyId, setKeyId] = useState("");
  const key = usable.find((s) => s.key === keyId) ?? usable[0] ?? null;
  const [f, setF] = useState({ name: "", symbol: "", description: "", website: "", twitter: "", telegram: "", buy: "0.1" });
  const [image, setImage] = useState<string | null>(null);
  const [bps, setBps] = useState(100);
  const [lock, setLock] = useState(true);
  const [step, setStep] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const file = useRef<HTMLInputElement>(null);
  const set = (k: keyof typeof f) => (v: string) => setF((x) => ({ ...x, [k]: v }));

  const pickImage = (fl: File | undefined) => {
    setErr(null);
    if (!fl) return;
    if (!/^image\/(png|jpeg|webp|gif)$/.test(fl.type)) { setErr("Image: png, jpeg, webp or gif"); return; }
    if (fl.size > 1_000_000) { setErr("Image: up to 1 MB"); return; }
    const r = new FileReader();
    r.onload = () => setImage(String(r.result));
    r.readAsDataURL(fl);
  };
  let buy: bigint | null = null, inputErr: string | null = null;
  try { buy = toBase(f.buy || "0", 9); } catch (e) { inputErr = (e as Error).message; }
  if (!inputErr && buy !== null && key && buy > BigInt(key.rules.perTradeLamports)) inputErr = `First buy is above this key's per-trade limit (${sol(key.rules.perTradeLamports)} SOL)`;
  // the program lends the create up to CREATE_BUDGET (API launch.ts) from the wallet; the unused part comes back
  const need = buy !== null ? CREATE_BUDGET + buy + (buy * 2n) / 100n : null;
  if (!inputErr && need !== null && w.balances && BigInt(w.balances.vault.spendableLamports) < need) inputErr = `Launching needs ${sol(need.toString())} SOL in this wallet: the first buy plus up to 0.02 SOL for pump.fun's creation (about 0.004 SOL is used, the rest stays in your wallet)`;
  const nameErr = f.name && new TextEncoder().encode(f.name).length > 32 ? "Name: up to 32 bytes" : null;
  const symErr = f.symbol && !/^[A-Za-z0-9$._-]{1,10}$/.test(f.symbol) ? "Ticker: up to 10 letters / digits" : null;
  const ready = key && f.name.trim() && f.symbol && image && !nameErr && !symErr && !inputErr && buy !== null;

  const launch = async () => {
    if (!ready || !key || buy === null) return;
    setErr(null);
    try {
      setStep("Uploading the coin's image and details…");
      const meta = await api.launchMeta({ name: f.name.trim(), symbol: f.symbol, description: f.description || undefined, website: f.website || undefined, twitter: f.twitter || undefined, telegram: f.telegram || undefined, image: image! });
      setStep("Preparing the launch…");
      const mintKp = Keypair.generate();
      const slippageBps = Math.min(500, key.rules.maxSlippageBps);
      const r = await api.launchQuote({ vault: w.vault!.address, sessionKey: key.key, mint: mintKp.publicKey.toBase58(), name: f.name.trim(), symbol: f.symbol, uri: meta.uri, buyLamports: buy.toString(), sellBps: bps, noWithdraw: lock, slippageBps });
      const bytes = checkLaunch(r.tx.message, {
        relayer: w.cfg.relayer, sessionKey: key.key, mint: mintKp.publicKey.toBase58(), programId: w.cfg.programId, vault: w.vault!.address,
        name: f.name.trim(), symbol: f.symbol, uri: meta.uri, sellBps: bps, noWithdraw: lock, buyLamports: buy, minOut: BigInt(r.quote.minOut), maxFeeBps: w.me.tier.tier.feeBps,
      });
      setStep("Signing and sending…");
      const sk = await sessionKeys.get(key.key, w.vault!.address);
      if (!sk) throw new Error("This session key is not on this device");
      const tx = new VersionedTransaction(VersionedMessage.deserialize(bytes));
      tx.sign([mintKp]);
      const mintSig = tx.signatures[tx.message.staticAccountKeys.findIndex((k) => k.equals(mintKp.publicKey))];
      await api.submit(r.tx.id, { signatures: { [key.key]: bs58.encode(sk.sign(bytes)), [mintKp.publicKey.toBase58()]: bs58.encode(mintSig) } });
      setStep(null);
      onLaunched();
      void w.reloadBalances().catch(() => {});
      location.assign(`/c/${mintKp.publicKey.toBase58()}`);
    } catch (e) { setStep(null); setErr(errorText(e)); }
  };

  if (items && usable.length === 0) return (
    <Tray>
      <div className="rounded-[22px] bg-app-tile">
        <Empty icon={RiKey2Line} title="Launching needs an “any token” session key" text="The coin is new, so it can’t be on an allow-list. The key pays the creation cost and your first buy from this wallet, within its limits." action={<Button leadingIcon={RiKey2Line} onClick={() => go("/keys")}>Create a session key</Button>} />
      </div>
    </Tray>
  );

  return (
    <div className="grid gap-4 lg:grid-cols-[1fr_380px]">
      <Tray>
        <div className="grid gap-4 rounded-[22px] bg-app-tile p-5 sm:grid-cols-[140px_1fr]">
          <div>
            <button type="button" onClick={() => file.current?.click()} className="flex aspect-square w-full flex-col items-center justify-center gap-2 overflow-hidden rounded-3xl border-2 border-dashed border-app-line text-text-tertiary hover:border-accent-300 hover:text-accent-600">
              {image ? <img src={image} alt="Coin image preview" className="size-full object-cover" /> : <><RiImageAddLine className="size-7" /><span className="text-caption-1-medium">Image</span></>}
            </button>
            <input ref={file} type="file" accept="image/png,image/jpeg,image/webp,image/gif" className="sr-only" aria-label="Coin image" onChange={(e) => pickImage(e.target.files?.[0])} />
            <p className="mt-1.5 text-center text-caption-2-regular text-text-tertiary">png, jpeg, webp, gif · 1 MB</p>
          </div>
          <div className="grid gap-3 sm:grid-cols-2">
            <Input label="Name" placeholder="My coin" value={f.name} onChange={set("name")} isInvalid={!!nameErr} errorMessage={nameErr ?? undefined} maxLength={32} />
            <Input label="Ticker" placeholder="COIN" value={f.symbol} onChange={set("symbol")} isInvalid={!!symErr} errorMessage={symErr ?? undefined} maxLength={10} />
            <Textarea label="Description (optional)" className="sm:col-span-2" rows={3} value={f.description} onChange={set("description")} maxLength={500} />
            <Input label="Website (optional)" placeholder="https://" leadingIcon={RiGlobalLine} value={f.website} onChange={set("website")} />
            <Input label="X (optional)" placeholder="https://x.com/…" leadingIcon={RiTwitterXLine} value={f.twitter} onChange={set("twitter")} />
            <Input label="Telegram (optional)" placeholder="https://t.me/…" leadingIcon={RiTelegramLine} value={f.telegram} onChange={set("telegram")} />
            <Input label="Your first buy (SOL)" inputMode="decimal" value={f.buy} onChange={set("buy")} isInvalid={!!inputErr} errorMessage={inputErr ?? undefined} hint={`Wallet: ${w.balances ? sol(w.balances.vault.spendableLamports) : "…"} SOL`} />
          </div>
        </div>
        <div className="mt-4 rounded-[22px] bg-app-tile p-5">
          <p className="text-[22px] leading-7 text-text-primary">Dev rules</p>
          <p className="mt-1 text-body-regular text-text-secondary">Enforced by the program on this wallet. Buyers see them on the coin page.</p>
          <div className="mt-5 grid gap-4 sm:grid-cols-2">
            <Select label="Daily sell limit" selectedKey={String(bps)} onSelectionChange={(k) => setBps(Number(k))} triggerClassName="w-full" popoverClassName="w-(--trigger-width)" className="gap-1.5">
              {LIMITS.map(([v, l]) => <SelectItem key={v} id={String(v)} textValue={l}>{l}</SelectItem>)}
            </Select>
            <Select label="Session key" selectedKey={key?.key ?? ""} onSelectionChange={(k) => setKeyId(String(k))} triggerClassName="w-full" popoverClassName="w-(--trigger-width)" className="gap-1.5">
              {usable.map((s) => <SelectItem key={s.key} id={s.key} textValue={local.find((l) => l.pubkey === s.key)?.label ?? short(s.key)}>{local.find((l) => l.pubkey === s.key)?.label ?? "Key"} · {sol(s.dailyLeftLamports, 2)} SOL left today</SelectItem>)}
            </Select>
          </div>
          <p className="mt-2 text-caption-1-regular text-text-tertiary">Sells from this wallet (and withdrawals, if allowed) count toward the daily limit.</p>
          <div className="mt-4 flex items-center justify-between gap-3 rounded-2xl bg-app-tray p-3">
            <div><p className="text-body-medium text-text-primary">Block token withdrawals</p><p className="text-caption-1-regular text-text-secondary">Dev tokens can only be sold here, under the limit above, never moved out.</p></div>
            <Switch isSelected={lock} onChange={setLock} aria-label="Block token withdrawals" />
          </div>
          <div className="mt-4 flex gap-3 rounded-2xl bg-warn-soft p-4 text-body-regular text-warn"><RiAlarmWarningLine className="mt-0.5 size-5 shrink-0" /><span><b className="font-semibold">Rules can be tightened later, never loosened.</b> Not by you, not by Enshrinc.</span></div>
        </div>
      </Tray>
      <Tray className="lg:self-start">
        <p className="mb-3 text-body-medium text-text-secondary">Preview</p>
        <div className="overflow-hidden rounded-[24px] bg-app-tile">
          <div className="relative h-24 bg-[radial-gradient(120%_140%_at_20%_0%,#ac7ffb,#5e25e4_45%,#0a002d)]"><Enshrined className="absolute right-3 top-3" /></div>
          <div className="relative -mt-8 px-5 pb-5">
            {image ? <img src={image} alt="" className="size-16 rounded-2xl object-cover ring-4 ring-app-tile" /> : <span className="grid size-16 place-items-center rounded-2xl bg-accent-500 text-[26px] font-semibold text-white ring-4 ring-app-tile">{(f.symbol || "?").slice(0, 1).toUpperCase()}</span>}
            <p className="mt-3 truncate text-title-2-medium text-text-primary">{f.name || "Your coin"}</p>
            <p className="text-body-regular text-text-secondary">${f.symbol || "TICKER"} · on pump.fun</p>
            <div className="mt-4 divide-y divide-app-line">
              <Row k="Dev can sell" v={LIMITS.find(([v]) => v === bps)?.[1] ?? ""} />
              <Row k="Dev withdrawals" v={lock ? <span className="inline-flex items-center gap-1"><RiLock2Line className="size-4" />Blocked</span> : "Within the limit"} />
            </div>
          </div>
        </div>
        <p className="mt-4 text-caption-1-regular text-text-tertiary">Creation costs about 0.004 SOL; the wallet needs 0.02 SOL on top of the first buy at launch, the unused part stays in it. Creator fees collect into this wallet; a share of them buys back and burns $ENSHRINC.</p>
        {err && <Callout tone="error" className="mt-3">{err}</Callout>}
        {step && <Callout tone="info" className="mt-3"><span className="inline-flex items-center gap-2"><Spinner />{step}</span></Callout>}
        <Button className="mt-4 h-14 w-full rounded-full text-[17px]" leadingIcon={RiRocket2Line} disabled={!ready || !!step || w.cfg.pause.trading} onClick={() => void launch()}>{w.cfg.pause.trading ? "Trading is paused" : "Launch on pump.fun"}</Button>
      </Tray>
    </div>
  );
}
