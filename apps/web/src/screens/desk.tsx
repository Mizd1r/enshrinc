/* Lend your bag, the trader's side and the mandate page. Outside the wallet shell: a trader only
   needs a login, not an Enshrinc wallet.
   /desk         trader profile (public showcase, taking requests), incoming requests, mandates you trade
   /m/<mandate>  one mandate: join from an invite link (#k=), trade it, collect the share; the owner
                 sees the same numbers and closes it with their Privy wallet */
import { useCallback, useEffect, useState } from "react";
import bs58 from "bs58";
import { RiArrowLeftLine, RiCoinsLine, RiHandCoinLine, RiLoginBoxLine, RiMailOpenLine, RiShieldCheckLine, RiUserStarLine } from "@remixicon/react";
import { cx } from "@/utils/cx";
import { Button } from "@/components/base/buttons/button";
import { Input } from "@/components/base/input/input";
import { Switch } from "@/components/base/switch/switch";
import { SegmentedControl, SegmentedControlItem } from "@/components/base/segmented-control/segmented-control";
import { Skeleton } from "@/components/base/skeleton/skeleton";
import { Toaster, toast } from "@/components/base/toast/toast";
import { useAccount } from "../lib/account.tsx";
import { api, errorText, ApiError, type Config, type InvitePreview, type LendRequest, type MandateView, type Me, type MyMandate, type HistoryEvent, type Quote, type TxToSign } from "../lib/api.ts";
import { TRADER, hasTraderKey, inviteSecret, join, traderKey } from "../lib/lend.ts";
import { sessionKeys } from "../lib/sessions.ts";
import { checkMandateClose, checkSwap } from "../lib/txcheck.ts";
import { unsignedTx } from "../lib/actions.ts";
import { b64 } from "../lib/keystore.ts";
import { explorer, fromBase, isAddress, short, sol, toBase, until } from "../lib/format.ts";
import { Callout, CopyText, Empty, H2, Row, Tray, copy } from "../ui/kit.tsx";
import { Logo } from "../ui/frame.tsx";

const MAX_FEE_BPS = 100; // the program's cap: the owner's tier decides the actual fee
const pnlCls = (v: number | bigint) => (v > 0 ? "text-up" : v < 0 ? "text-down" : "text-text-secondary");

function Frame({ children, title, sub }: { children: React.ReactNode; title: string; sub?: React.ReactNode }) {
  return (
    <div className="mx-auto min-h-dvh max-w-[1280px]">
      <header className="flex items-center justify-between gap-4 px-4 pb-2 pt-4 sm:px-8 sm:pt-7">
        <Logo />
        <div className="flex gap-2">
          <a href="/desk" className="grid h-11 place-items-center rounded-full bg-app-pill px-4 text-body-medium text-text-primary shadow-xs hover:bg-background-primary-hover">Trader desk</a>
          <a href="/lend" className="grid h-11 place-items-center rounded-full bg-app-pill px-4 text-body-medium text-text-primary shadow-xs hover:bg-background-primary-hover">Wallet</a>
        </div>
      </header>
      <main id="main" className="screen-in px-3 pb-24 sm:px-8">
        <div className="px-1 pb-6 pt-6 sm:pt-10">
          <h1 className="text-[32px] font-normal leading-[1.1] tracking-[-0.025em] text-text-primary sm:text-[40px]">{title}</h1>
          {sub && <p className="mt-3 text-headline-regular text-text-secondary">{sub}</p>}
        </div>
        <div className="rounded-[36px] bg-app-panel p-3 sm:p-4">{children}</div>
      </main>
      <Toaster />
    </div>
  );
}

export default function Desk({ cfg, mandate }: { cfg: Config; mandate: string | null }) {
  const acc = useAccount();
  if (mandate) return <MandatePage cfg={cfg} address={mandate} />;
  if (!acc.ready) return null;
  if (!acc.authenticated) return <Frame title="Trader desk"><LoginBox text="Log in to open your trader profile and the mandates you trade." /></Frame>;
  return <TraderDesk />;
}

function LoginBox({ text }: { text: string }) {
  const acc = useAccount();
  return (
    <Tray><div className="rounded-[22px] bg-app-tile"><Empty icon={RiLoginBoxLine} title="Log in" text={text} action={<Button onClick={() => acc.login()}>Log in</Button>} /></div></Tray>
  );
}

/* ── /desk ────────────────────────────────────────────────────────────── */

function TraderDesk() {
  const [p, setP] = useState<{ handle: string; bio: string; payout: string; public: boolean; accepting: boolean } | null>(null);
  const [saved, setSaved] = useState(false);
  const [defaultPayout, setDefaultPayout] = useState<string | null>(null);
  const [reqs, setReqs] = useState<LendRequest[] | null>(null);
  const [mine, setMine] = useState<MyMandate[] | null>(null);
  const [busy, setBusy] = useState(false);
  const reload = useCallback(() => {
    api.lend.profile().then((r) => { setDefaultPayout(r.defaultPayout); setSaved(!!r.profile); setP(r.profile ? { ...r.profile } : { handle: "", bio: "", payout: r.defaultPayout ?? "", public: true, accepting: true }); }, () => {});
    api.lend.requests().then((r) => setReqs(r.incoming), () => setReqs([]));
    api.lend.mine().then((r) => setMine(r.trading), () => setMine([]));
  }, []);
  useEffect(reload, [reload]);
  const save = async () => {
    if (!p) return;
    setBusy(true);
    try { const r = await api.lend.saveProfile({ ...p, payout: p.payout || undefined }); setP({ ...r.profile }); setSaved(true); toast.success(r.profile.public ? "Profile is public on the showcase" : "Profile saved (hidden)"); }
    catch (e) { toast.error("Couldn’t save", { description: errorText(e) }); } finally { setBusy(false); }
  };
  const answer = async (r: LendRequest, accept: boolean) => {
    try {
      // the key is made here and never leaves this browser; the owner signs the mandate with its public key
      const key = accept ? await sessionKeys.create(TRADER, `Request ${r.id.slice(0, 6)}`) : undefined;
      await api.lend.answer(r.id, { accept, key });
      toast.success(accept ? "Accepted. The owner funds it next." : "Declined");
      reload();
    } catch (e) { toast.error("Couldn’t answer", { description: errorText(e) }); }
  };
  const payoutErr = p?.payout && !isAddress(p.payout) ? "Not a Solana address" : null;
  return (
    <Frame title="Trader desk" sub="Trade other people’s bags inside their rules. You can never withdraw their money; your share of realized profit is paid to your wallet by the program.">
      <div className="grid gap-3 lg:grid-cols-[minmax(0,1fr)_400px]">
        <Tray>
          <H2 className="mb-3">Mandates you trade</H2>
          {!mine ? <Skeleton className="h-24 rounded-[22px]" /> : !mine.length ? <div className="rounded-[22px] bg-app-tile"><Empty icon={RiHandCoinLine} title="None yet" text="Open an invite link from an owner, or accept a request below." /></div> : (
            <ul className="flex flex-col gap-3" data-testid="trading">
              {mine.map((m) => (
                <li key={m.address}><a href={`/m/${m.address}`} className="flex flex-wrap items-center justify-between gap-3 rounded-[22px] bg-app-tile p-4 hover:bg-background-primary-hover">
                  <span className="text-body-medium text-text-primary">{sol(m.depositLamports, 3)} SOL · {m.shareBps / 100}% share</span>
                  <span className={cx("num text-body-medium", pnlCls(m.pnlPct))}>{m.pnlPct > 0 ? "+" : ""}{m.pnlPct.toFixed(2)}%</span>
                  <span className="text-caption-1-regular text-text-secondary">{m.open ? `ends ${until(m.expiresAt)}` : "closed"}</span>
                </a></li>
              ))}
            </ul>
          )}
          <H2 className="mb-3 mt-6">Requests from owners</H2>
          {!reqs ? <Skeleton className="h-20 rounded-[22px]" /> : !reqs.length ? <div className="rounded-[22px] bg-app-tile"><Empty icon={RiMailOpenLine} title="No requests" text="Make your profile public and turn on “Taking requests”." /></div> : (
            <ul className="flex flex-col gap-3" data-testid="incoming">
              {reqs.map((r) => (
                <li key={r.id} className="rounded-[22px] bg-app-tile p-4">
                  <p className="text-body-medium text-text-primary">{sol(r.amount, 3)} SOL · your share {r.shareBps / 100}% · ends {until(r.rules.expiresAt)}</p>
                  <p className="text-caption-1-regular text-text-secondary">Per trade {sol(r.rules.perTradeLamports)} SOL · daily {sol(r.rules.dailyLamports)} SOL · slippage ≤ {r.rules.maxSlippageBps / 100}%{r.note ? ` · “${r.note}”` : ""}</p>
                  {r.status === "pending" ? (
                    <div className="mt-3 flex gap-2"><Button size="small" onClick={() => void answer(r, true)}>Accept</Button><Button size="small" variant="secondary" onClick={() => void answer(r, false)}>Decline</Button></div>
                  ) : <p className="mt-2 text-caption-1-medium text-accent-700">Accepted · waiting for the owner to fund it</p>}
                </li>
              ))}
            </ul>
          )}
        </Tray>
        <Tray className="lg:self-start">
          <H2 className="mb-3">Your trader profile</H2>
          {!p ? <Skeleton className="h-56 rounded-[22px]" /> : (
            <div className="flex flex-col gap-3 rounded-[22px] bg-app-tile p-4" data-testid="profile">
              <Input label="Handle" value={p.handle} onChange={(v) => setP({ ...p, handle: v.toLowerCase().replace(/[^a-z0-9_]/g, "").slice(0, 20) })} placeholder="3–20: a-z 0-9 _" />
              <Input label="About you" value={p.bio} onChange={(v) => setP({ ...p, bio: v.slice(0, 280) })} placeholder="Style, size, what you trade" />
              <Input label="Payout address" value={p.payout} onChange={(v) => setP({ ...p, payout: v.trim() })} inputDir="ltr" spellCheck="false" isInvalid={!!payoutErr} hint={payoutErr ?? (p.payout === defaultPayout ? "Your Privy wallet" : "Where your share is paid")} />
              <label className="flex items-center justify-between gap-3 text-body-regular text-text-primary">Show on the showcase<Switch isSelected={p.public} onChange={(v) => setP({ ...p, public: v, accepting: v && p.accepting })} aria-label="Public profile" /></label>
              <label className="flex items-center justify-between gap-3 text-body-regular text-text-primary">Taking requests<Switch isSelected={p.accepting} isDisabled={!p.public} onChange={(v) => setP({ ...p, accepting: v })} aria-label="Taking requests" /></label>
              <Button isDisabled={busy || p.handle.length < 3 || !!payoutErr} onClick={() => void save()} data-testid="save-profile">{saved ? "Save" : "Create profile"}</Button>
              <p className="flex items-start gap-1.5 text-caption-1-regular text-text-tertiary"><RiShieldCheckLine className="mt-0.5 size-4 shrink-0" />The showcase shows your on-chain results across mandates: PnL at liquidation value, volume, trades, drawdown. Owners stay private.</p>
            </div>
          )}
        </Tray>
      </div>
    </Frame>
  );
}

/* ── /m/<mandate> ─────────────────────────────────────────────────────── */

function MandatePage({ cfg, address }: { cfg: Config; address: string }) {
  const acc = useAccount();
  const [secret] = useState(inviteSecret);
  const [preview, setPreview] = useState<InvitePreview | null>(null);
  const [m, setM] = useState<MandateView | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [joining, setJoining] = useState(false);
  const load = useCallback(() => api.lend.mandate(address).then((x) => { setM(x); setErr(null); }, (e) => setErr(e instanceof ApiError && e.status === 404 ? null : errorText(e))), [address]);
  useEffect(() => { api.lend.invite(address).then(setPreview, () => {}); }, [address]);
  useEffect(() => {
    if (!acc.authenticated) return;
    if (secret) {
      setJoining(true);
      join(address, secret).then((x) => { setM(x); toast.success("You joined this mandate", { description: "The key is stored on this device." }); }, (e) => setErr(errorText(e))).finally(() => setJoining(false));
    } else void load();
  }, [acc.authenticated, secret, address, load]);
  useEffect(() => { if (!m?.open) return; const t = setInterval(() => document.visibilityState === "visible" && void load(), 20_000); return () => clearInterval(t); }, [m?.open, load]);

  const terms = preview && (
    <div className="rounded-[22px] bg-app-tile px-4 py-1">
      <Row k="Amount" v={`${sol(preview.depositLamports)} SOL`} />
      <Row k="Trader’s share" v={`${preview.shareBps / 100}% of profit above the high-water mark`} />
      <Row k="Per trade · daily" v={`${sol(preview.rules.perTradeLamports)} · ${sol(preview.rules.dailyLamports)} SOL`} />
      <Row k="Ends" v={until(preview.rules.expiresAt)} />
      <Row k="Share paid to" v={<span className="mono">{short(preview.payout, 6)}</span>} />
    </div>
  );
  if (!acc.ready) return null;
  if (!acc.authenticated) return (
    <Frame title={secret ? "You’re invited to trade a mandate" : "Mandate"} sub={secret ? "Log in to accept. You trade inside the owner’s rules and can never withdraw." : undefined}>
      <div className="grid gap-3 lg:grid-cols-2"><LoginBox text="Log in with Privy. You don’t need an Enshrinc wallet to trade a mandate." />{terms && <Tray>{terms}</Tray>}</div>
    </Frame>
  );
  if (joining) return <Frame title="Joining the mandate…"><Skeleton className="h-40 rounded-[28px]" /></Frame>;
  if (!m) return (
    <Frame title="Mandate">
      {err ? <Callout tone="error">{err}</Callout> : preview ? <Callout>This mandate isn’t linked to your account. Open the invite link the owner sent you on this device.</Callout> : <Skeleton className="h-40 rounded-[28px]" />}
    </Frame>
  );
  return <MandateBody cfg={cfg} m={m} reload={load} />;
}

function Stat({ k, v, cls, testid }: { k: string; v: string; cls?: string; testid?: string }) {
  return <div className="rounded-[18px] bg-app-tile p-3"><p className="text-caption-1-regular text-text-tertiary">{k}</p><p className={cx("num mt-0.5 text-headline-medium text-text-primary", cls)} data-testid={testid}>{v}</p></div>;
}

function MandateBody({ cfg, m, reload }: { cfg: Config; m: MandateView; reload(): Promise<void> }) {
  const acc = useAccount();
  const trader = m.role === "trader";
  const [hasKey, setHasKey] = useState<boolean | null>(null);
  const [hist, setHist] = useState<HistoryEvent[] | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [me, setMe] = useState<Me | null>(null);
  useEffect(() => { if (trader) void hasTraderKey(m.traderKey).then(setHasKey); }, [trader, m.traderKey]);
  useEffect(() => { api.lend.history(m.address).then((r) => setHist(r.items), () => setHist([])); }, [m.address, m.trades]);
  useEffect(() => { if (!trader) api.me().then(setMe, () => {}); }, [trader]);
  const pnl = BigInt(m.pnlLamports);
  const due = BigInt(m.dueLamports);

  const collect = async () => {
    setBusy("settle");
    try { const r = await api.lend.settle(m.address); toast.success(`Paid ${sol(r.paidLamports)} SOL to ${short(m.payout)}`, { actions: [{ label: "View", onClick: () => window.open(explorer(cfg.network, "tx", r.signature), "_blank", "noopener") }] }); await reload(); }
    catch (e) { toast.error("Couldn’t collect", { description: errorText(e) }); } finally { setBusy(null); }
  };
  const close = async () => {
    const v = me?.vaults.find((x) => x.address === m.vault);
    const g = acc.wallets.find((w) => w.address === v?.guardian);
    if (!v || !g) { toast.error("Log in with the Privy account that owns this wallet"); return; }
    if (!confirm(m.positions.length ? `Close the mandate? SOL goes back to your wallet now; ${m.positions.length} open position(s) are moved to your wallet as tokens. The trader gets no share of unsold positions.` : "Close the mandate? Everything goes back to your wallet; the trader is paid any share already due.")) return;
    setBusy("close");
    try {
      const { tx } = await api.lend.close(m.address);
      const bytes = checkMandateClose(tx.message, { relayer: cfg.relayer, guardian: g.address, programId: cfg.programId, mandate: m.address, vault: v.address });
      const signed = await g.signTransaction(unsignedTx(bytes));
      await api.submit(tx.id, { signedTx: b64(signed) });
      toast.success("Mandate closed", { description: "SOL and positions are back in your wallet." });
      await reload();
    } catch (e) { toast.error("Couldn’t close", { description: errorText(e) }); } finally { setBusy(null); }
  };

  return (
    <Frame title={trader ? "Your mandate" : "Lent to a trader"} sub={<>
      {sol(m.depositLamports)} SOL · {m.shareBps / 100}% share · {m.open ? (m.expired ? "term ended" : `ends ${until(m.rules.expiresAt)}`) : "closed"} · <CopyText value={m.address} what="Mandate address" label={short(m.address)} />
    </>}>
      <div className="grid gap-3 lg:grid-cols-[minmax(0,1fr)_420px]">
        <div className="flex min-w-0 flex-col gap-3">
          <Tray>
            <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
              <Stat k="Equity (liquidation)" v={`${sol(m.equityLamports)} SOL`} testid="equity" />
              <Stat k="PnL" v={`${pnl > 0n ? "+" : ""}${sol(m.pnlLamports)} SOL · ${m.pnlPct > 0 ? "+" : ""}${m.pnlPct.toFixed(2)}%`} cls={pnlCls(pnl)} testid="pnl" />
              <Stat k="Paid to trader" v={`${sol(m.paidLamports)} SOL`} />
              <Stat k="Due now" v={`${sol(m.dueLamports)} SOL`} testid="due" />
              <Stat k="High-water mark" v={`${sol(m.hwmLamports)} SOL`} />
              <Stat k="Volume" v={`${sol(m.volumeLamports, 2)} SOL`} />
              <Stat k="Trades" v={String(m.trades)} testid="trades" />
              <Stat k="Max drawdown" v={`${m.maxDrawdownPct.toFixed(2)}%`} />
            </div>
            <p className="mt-3 text-caption-1-regular text-text-tertiary">PnL counts open positions at what selling them now would return (liquidation value). The trader’s share is paid only from realized profit: when every position is sold and the mandate is above its high-water mark.</p>
          </Tray>
          <Tray>
            <H2 className="mb-3">Positions</H2>
            <div className="rounded-[22px] bg-app-tile px-4 py-1" data-testid="positions">
              <Row k="SOL" v={`${sol(m.solEquityLamports)} SOL`} />
              {m.positions.map((p) => (
                <Row key={p.mint} k={<CopyText value={p.mint} what="Mint" label={short(p.mint)} />} v={<span className="num">{fromBase(p.amount, p.decimals ?? 0)} · worth {sol(p.liquidationLamports)} SOL now</span>} />
              ))}
              {!m.positions.length && <p className="py-3 text-body-regular text-text-secondary">No open positions.</p>}
            </div>
          </Tray>
          <Tray>
            <H2 className="mb-3">Trades</H2>
            {!hist ? <Skeleton className="h-16 rounded-[22px]" /> : !hist.length ? <p className="px-1 text-body-regular text-text-secondary">No trades yet.</p> : (
              <ul className="divide-y divide-app-line rounded-[22px] bg-app-tile px-4" data-testid="mandate-history">
                {hist.map((e) => (
                  <li key={e.id} className="flex flex-wrap items-center justify-between gap-2 py-2.5 text-body-regular">
                    <span className={e.ok ? "text-text-primary" : "text-down"}>{e.kind === "swap" ? `${e.side === "sell" ? "Sell" : "Buy"} ${short(e.mint ?? "")}` : "Rejected"}</span>
                    <span className="num text-text-secondary">{e.solAmount ? `${sol(e.solAmount)} SOL` : e.error}</span>
                    <a className="text-caption-1-regular text-accent-600" href={explorer(cfg.network, "tx", e.signature)} target="_blank" rel="noopener noreferrer">{new Date(e.time).toLocaleString()}</a>
                  </li>
                ))}
              </ul>
            )}
          </Tray>
        </div>
        <div className="flex flex-col gap-3 lg:self-start">
          {trader && m.open && (hasKey === false
            ? <Callout tone="warn">The key for this mandate is not on this device. Open the owner’s invite link here, or trade from the device you accepted it on.</Callout>
            : <Terminal cfg={cfg} m={m} onTraded={reload} />)}
          {trader && m.open && (
            <Tray>
              <Button className="w-full" isDisabled={due <= 0n || m.positions.length > 0 || busy === "settle"} onClick={() => void collect()} data-testid="collect">
                {busy === "settle" ? "Collecting…" : due > 0n ? `Collect ${sol(m.dueLamports)} SOL share` : "No share due"}
              </Button>
              <p className="mt-2 text-caption-1-regular text-text-tertiary">{m.positions.length ? "Sell every position to realize profit; then your share can be paid." : `Paid to ${short(m.payout, 6)}. Only profit above ${sol(m.hwmLamports)} SOL counts.`}</p>
            </Tray>
          )}
          {!trader && m.open && (
            <Tray>
              <H2 className="mb-2">Close</H2>
              <p className="mb-3 text-body-regular text-text-secondary">SOL returns to your wallet at once; open positions move to your wallet as tokens. Signed with your Privy wallet.</p>
              <Button className="w-full" color="secondary-destructive" isDisabled={busy === "close"} onClick={() => void close()} data-testid="close-mandate">{busy === "close" ? "Closing…" : "Close mandate"}</Button>
            </Tray>
          )}
          <Tray>
            <H2 className="mb-2">Rules</H2>
            <div className="rounded-[22px] bg-app-tile px-4 py-1">
              <Row k="Per trade" v={`${sol(m.rules.perTradeLamports)} SOL`} />
              <Row k="Daily" v={`${sol(m.rules.dailyLamports)} SOL · ${sol(BigInt(m.rules.dailyLamports) - BigInt(m.spentTodayLamports))} left today`} />
              <Row k="Max slippage" v={`${m.rules.maxSlippageBps / 100}%`} />
              <Row k="Share paid to" v={<span className="mono">{short(m.payout, 6)}</span>} />
            </div>
          </Tray>
        </div>
      </div>
    </Frame>
  );
}

function Terminal({ cfg, m, onTraded }: { cfg: Config; m: MandateView; onTraded(): Promise<void> }) {
  const [side, setSide] = useState<"buy" | "sell">("buy");
  const [mint, setMint] = useState(m.positions[0]?.mint ?? "");
  const [amt, setAmt] = useState("");
  const [slip, setSlip] = useState(String(Math.min(1, m.rules.maxSlippageBps / 100)));
  const [dec, setDec] = useState<number | null>(null);
  const [sym, setSym] = useState<string | null>(null);
  const [quote, setQuote] = useState<{ q: Quote; tx: TxToSign; amount: bigint } | null>(null);
  const [busy, setBusy] = useState<"quote" | "send" | null>(null);
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => {
    setDec(null); setSym(null); setQuote(null);
    if (!isAddress(mint)) return;
    const pos = m.positions.find((p) => p.mint === mint);
    if (pos?.decimals != null) setDec(pos.decimals);
    const ac = new AbortController();
    api.token(mint, ac.signal).then((t) => { setDec(t.decimals); setSym(t.symbol); }, () => {});
    return () => ac.abort();
  }, [mint, m.positions]);
  const held = m.positions.find((p) => p.mint === mint);
  const getQuote = async () => {
    setErr(null); setQuote(null);
    let base: bigint;
    try { base = toBase(amt, side === "buy" ? 9 : dec ?? 0); } catch { setErr("Enter an amount"); return; }
    if (base <= 0n) { setErr("Enter an amount"); return; }
    setBusy("quote");
    try { const r = await api.lend.quote(m.address, { sessionKey: m.traderKey, mint, side, amount: base.toString(), slippageBps: Math.round(Number(slip) * 100) }); setQuote({ q: r.quote, tx: r.tx, amount: base }); }
    catch (e) { setErr(errorText(e)); } finally { setBusy(null); }
  };
  const send = async () => {
    if (!quote) return;
    setBusy("send"); setErr(null);
    try {
      const sk = await traderKey(m.traderKey);
      if (!sk) throw new Error("The key for this mandate is not on this device");
      const bytes = checkSwap(quote.tx.message, { relayer: cfg.relayer, sessionKey: m.traderKey, programId: cfg.programId, side, amount: quote.amount, minOut: BigInt(quote.q.minOut), maxFeeBps: MAX_FEE_BPS, mandate: m.address });
      const r = await api.submit(quote.tx.id, { signatures: { [m.traderKey]: bs58.encode(sk.sign(bytes)) } });
      toast.success(side === "buy" ? "Bought" : "Sold", { actions: [{ label: "View", onClick: () => window.open(explorer(cfg.network, "tx", r.signature), "_blank", "noopener") }] });
      setQuote(null); setAmt("");
      setTimeout(() => void onTraded(), 1500);
    } catch (e) { setErr(errorText(e)); if (e instanceof ApiError && (e.code === "quote_expired" || e.status === 404)) setQuote(null); }
    finally { setBusy(null); }
  };
  return (
    <Tray>
      <H2 className="mb-3">Trade</H2>
      <div className="flex flex-col gap-3 rounded-[22px] bg-app-tile p-4" data-testid="terminal">
        <SegmentedControl aria-label="Side" selectedKeys={[side]} onSelectionChange={(k) => { const x = [...k][0]; if (x) { setSide(String(x) as "buy" | "sell"); setQuote(null); setAmt(""); } }}>
          <SegmentedControlItem id="buy">Buy</SegmentedControlItem>
          <SegmentedControlItem id="sell">Sell</SegmentedControlItem>
        </SegmentedControl>
        <Input label="Token mint" value={mint} onChange={(v) => setMint(v.trim())} placeholder="Paste a token address" inputDir="ltr" spellCheck="false" hint={sym ? `$${sym}` : undefined} />
        <Input label={side === "buy" ? "Spend (SOL)" : `Sell${sym ? ` (${sym})` : ""}`} value={amt} onChange={(v) => { setAmt(v); setQuote(null); }} inputMode="decimal"
          hint={side === "buy" ? `Mandate SOL: ${sol(m.solEquityLamports)}` : held ? `Holding ${fromBase(held.amount, held.decimals ?? 0)}` : undefined} />
        {side === "sell" && held && <Button size="small" variant="secondary" onClick={() => { setAmt(fromBase(held.amount, held.decimals ?? 0, 12).replace(/,/g, "")); setQuote(null); }}>Sell all</Button>}
        <Input label="Slippage (%)" value={slip} onChange={(v) => { setSlip(v); setQuote(null); }} inputMode="decimal" hint={`Max ${m.rules.maxSlippageBps / 100}% by the owner’s rules`} />
        {quote && (
          <div className="rounded-2xl bg-app-tray px-3 py-1" data-testid="quote">
            <Row k="You get" v={side === "buy" ? `${fromBase(quote.q.outAmount, dec ?? 0)} ${sym ?? ""}` : `${sol(quote.q.outAmount)} SOL`} />
            <Row k="At least" v={side === "buy" ? fromBase(quote.q.minOut, dec ?? 0) : `${sol(quote.q.minOut)} SOL`} />
            <Row k="Platform fee" v={`${quote.q.feeBps / 100}% · paid by the mandate`} />
          </div>
        )}
        {err && <p role="alert" className="text-body-regular text-down">{err}</p>}
        {!quote
          ? <Button isDisabled={busy !== null || !isAddress(mint) || !amt} onClick={() => void getQuote()} data-testid="get-quote">{busy === "quote" ? "Getting a quote…" : "Get quote"}</Button>
          : <Button isDisabled={busy !== null} onClick={() => void send()} data-testid="confirm-trade">{busy === "send" ? "Sending…" : `Confirm ${side}`}</Button>}
        <p className="text-caption-1-regular text-text-tertiary"><RiCoinsLine className="mr-1 inline size-4" />The key signs here; the Enshrinc relayer pays the network fee. Tokens and SOL stay inside the mandate.</p>
      </div>
    </Tray>
  );
}
