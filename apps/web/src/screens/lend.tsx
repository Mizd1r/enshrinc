/* Lend your bag (hidden update; shown only when switched on): the owner's side. A showcase of
   traders with on-chain results, new mandates (by invite link or by request to a trader), the
   owner's mandates and requests. The trader's side lives on /desk and /m/<mandate>. */
import { useEffect, useState } from "react";
import { RiAddLine, RiHandCoinLine, RiLink, RiMailSendLine, RiShieldCheckLine, RiUserStarLine, RiArrowRightUpLine } from "@remixicon/react";
import { cx } from "@/utils/cx";
import { Button } from "@/components/base/buttons/button";
import { Modal, ModalBody, ModalFooter, ModalHeader } from "@/components/base/modal/modal";
import { Input } from "@/components/base/input/input";
import { Checkbox } from "@/components/base/checkbox/checkbox";
import { SegmentedControl, SegmentedControlItem } from "@/components/base/segmented-control/segmented-control";
import { Skeleton } from "@/components/base/skeleton/skeleton";
import { toast } from "@/components/base/toast/toast";
import { useWallet } from "../lib/wallet.tsx";
import { api, errorText, type LendRequest, type MyMandate, type TraderRow } from "../lib/api.ts";
import { DEFAULT_TERMS, inviteFor, newInviteKey, termsOf, type Terms } from "../lib/lend.ts";
import { Enshrinc } from "../../../../packages/enshrinc-sdk/src/index.ts";
import { PublicKey } from "@solana/web3.js";
import { go } from "../lib/router.ts";
import { isAddress, short, sol, until } from "../lib/format.ts";
import { Callout, CopyText, Empty, H2, PageHead, Panel, Row, Tray, copy } from "../ui/kit.tsx";

type Tab = "traders" | "mine" | "requests";
const pnlCls = (v: number) => (v > 0 ? "text-up" : v < 0 ? "text-down" : "text-text-secondary");
const signedPct = (v: number) => `${v > 0 ? "+" : ""}${v.toFixed(2)}%`;
const ROUTES: [number, string][] = [[1, "Jupiter"], [2, "pump.fun"], [4, "PumpSwap"]];

export default function Lend() {
  const w = useWallet();
  const included = !!w.me.tier.tier.features.lend;
  const [tab, setTab] = useState<Tab>("traders");
  const [traders, setTraders] = useState<TraderRow[] | null>(null);
  const [sort, setSort] = useState("pnl");
  const [mine, setMine] = useState<{ lent: MyMandate[]; trading: MyMandate[] } | null>(null);
  const [reqs, setReqs] = useState<{ outgoing: LendRequest[]; incoming: LendRequest[] } | null>(null);
  const [form, setForm] = useState<{ trader: TraderRow | null } | null>(null);
  const [invite, setInvite] = useState<{ mandate: string; link: string } | null>(null);

  const reload = () => {
    api.lend.traders(sort).then((r) => setTraders(r.items), () => setTraders([]));
    api.lend.mine().then(setMine, () => setMine({ lent: [], trading: [] }));
    api.lend.requests().then(setReqs, () => setReqs({ outgoing: [], incoming: [] }));
  };
  useEffect(reload, [sort]);

  const fund = async (r: LendRequest) => {
    const sig = await w.sign({
      title: `Fund mandate for @${r.trader}`, done: "Mandate funded",
      summary: [{ k: "Trader", v: `@${r.trader}` }, { k: "Amount", v: `${sol(r.amount)} SOL` }, { k: "Trader’s share", v: `${r.shareBps / 100}% of profit above the high-water mark` }, { k: "Ends", v: until(r.rules.expiresAt) }],
      action: { kind: "create_mandate", key: r.traderKey!, payout: r.payout, amount: r.amount, shareBps: r.shareBps, rules: r.rules, requestId: r.id },
    });
    if (sig) reload();
  };
  const cancel = async (r: LendRequest) => { try { await api.lend.answer(r.id, { accept: false }); reload(); } catch (e) { toast.error("Couldn’t cancel", { description: errorText(e) }); } };
  const pendingOut = reqs?.outgoing.filter((r) => r.status === "accepted").length ?? 0;

  return (
    <div className="screen-in">
      <PageHead title="Lend your bag" sub="A trader trades part of your SOL under rules you sign. They can never withdraw; they earn a share of realized profit only."
        right={<div className="flex flex-wrap gap-2">
          <Button variant="secondary" leadingIcon={RiArrowRightUpLine} onClick={() => location.assign("/desk")}>Trader desk</Button>
          <Button leadingIcon={RiAddLine} isDisabled={!included || !w.key} onClick={() => setForm({ trader: null })} data-testid="new-mandate">New mandate</Button>
        </div>} />
      <Panel>
        {!included && (
          <div className="mb-4 flex flex-wrap items-center gap-3 rounded-2xl bg-accent-50 p-4 text-body-regular text-accent-800">
            <span className="flex-1">Lending your bag is part of the Holder and Pro tiers. You can still browse traders.</span>
            <Button size="small" onClick={() => go("/tier")}>See tiers</Button>
          </div>
        )}
        <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
          <SegmentedControl aria-label="Section" selectedKeys={[tab]} onSelectionChange={(k) => { const x = [...k][0]; if (x) setTab(String(x) as Tab); }}>
            <SegmentedControlItem id="traders">Traders</SegmentedControlItem>
            <SegmentedControlItem id="mine">Your mandates{mine?.lent.length ? ` · ${mine.lent.length}` : ""}</SegmentedControlItem>
            <SegmentedControlItem id="requests">Requests{pendingOut ? ` · ${pendingOut} to fund` : ""}</SegmentedControlItem>
          </SegmentedControl>
          {tab === "traders" && (
            <SegmentedControl aria-label="Sort traders" selectedKeys={[sort]} onSelectionChange={(k) => { const x = [...k][0]; if (x) setSort(String(x)); }}>
              <SegmentedControlItem id="pnl">PnL</SegmentedControlItem>
              <SegmentedControlItem id="volume">Volume</SegmentedControlItem>
              <SegmentedControlItem id="drawdown">Lowest drawdown</SegmentedControlItem>
            </SegmentedControl>
          )}
        </div>
        <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_360px]">
          <Tray>
            {tab === "traders" && <Traders list={traders} canAsk={included && !!w.key} onAsk={(t) => setForm({ trader: t })} />}
            {tab === "mine" && <Mine list={mine?.lent ?? null} onInvite={setInvite} />}
            {tab === "requests" && <Requests list={reqs?.outgoing ?? null} onFund={(r) => void fund(r)} onCancel={(r) => void cancel(r)} />}
          </Tray>
          <Tray className="lg:self-start">
            <H2 className="mb-3">How a mandate works</H2>
            <div className="rounded-[22px] bg-app-tile px-4 py-1">
              <Row k="Money sits in" v="A separate on-chain account of your wallet" />
              <Row k="Trader can withdraw" v={<span className="text-up">Never</span>} />
              <Row k="Limits" v="Per trade, per day, slippage, term" />
              <Row k="Trader’s share" v="Of profit above the high-water mark, paid only when every position is sold" />
              <Row k="You can close" v="Any time: SOL back at once, open positions moved to your wallet" />
            </div>
            <p className="mt-3 flex items-start gap-1.5 text-caption-1-regular text-text-tertiary"><RiShieldCheckLine className="mt-0.5 size-4 shrink-0" />Results on the showcase are on-chain. Open positions are valued at what selling them now would return, so an illiquid coin shows its real worth, not its chart price.</p>
            {(mine?.trading.length ?? 0) > 0 && <Button variant="secondary" className="mt-4 w-full" onClick={() => location.assign("/desk")}>You trade {mine!.trading.length} mandate{mine!.trading.length > 1 ? "s" : ""} · open desk</Button>}
          </Tray>
        </div>
      </Panel>
      {form && <NewMandate trader={form.trader} onClose={() => setForm(null)} onDone={(x) => { setForm(null); reload(); if (x) setInvite(x); else setTab("requests"); }} />}
      {invite && <InviteModal {...invite} onClose={() => setInvite(null)} />}
    </div>
  );
}

function Stat({ k, v, cls }: { k: string; v: string; cls?: string }) {
  return <div className="min-w-0"><p className="text-caption-1-regular text-text-tertiary">{k}</p><p className={cx("num truncate text-body-medium text-text-primary", cls)}>{v}</p></div>;
}

function Traders({ list, canAsk, onAsk }: { list: TraderRow[] | null; canAsk: boolean; onAsk(t: TraderRow): void }) {
  if (!list) return <div className="flex flex-col gap-3">{[0, 1, 2].map((i) => <Skeleton key={i} className="h-24 rounded-[22px]" />)}</div>;
  if (!list.length) return <div className="rounded-[22px] bg-app-tile"><Empty icon={RiUserStarLine} title="No traders yet" text="Traders open a public profile on the trader desk. Their results here come from their mandates on-chain." /></div>;
  return (
    <ul className="flex flex-col gap-3" data-testid="traders">
      {list.map((t) => (
        <li key={t.handle} className="rounded-[22px] bg-app-tile p-4">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div className="min-w-0">
              <p className="text-headline-medium text-text-primary">@{t.handle}</p>
              {t.bio && <p className="mt-0.5 text-body-regular text-text-secondary">{t.bio}</p>}
            </div>
            {t.accepting ? <Button size="small" leadingIcon={RiMailSendLine} isDisabled={!canAsk} onClick={() => onAsk(t)}>Ask to trade</Button> : <span className="rounded-full bg-app-tray px-3 py-1 text-caption-1-medium text-text-secondary">Not taking requests</span>}
          </div>
          <div className="mt-3 grid grid-cols-2 gap-3 sm:grid-cols-5">
            <Stat k="PnL" v={`${signedPct(t.pnlPct)} · ${sol(t.pnlLamports, 3)} SOL`} cls={pnlCls(t.pnlPct)} />
            <Stat k="Volume" v={`${sol(t.volumeLamports, 2)} SOL`} />
            <Stat k="Trades" v={String(t.trades)} />
            <Stat k="Max drawdown" v={`${t.maxDrawdownPct.toFixed(2)}%`} />
            <Stat k="Mandates" v={`${t.mandates} · ${t.active} open`} />
          </div>
        </li>
      ))}
    </ul>
  );
}

function Mine({ list, onInvite }: { list: MyMandate[] | null; onInvite(x: { mandate: string; link: string }): void }) {
  if (!list) return <Skeleton className="h-32 rounded-[22px]" />;
  if (!list.length) return <div className="rounded-[22px] bg-app-tile"><Empty icon={RiHandCoinLine} title="No mandates yet" text="Create one with an invite link, or ask a trader from the showcase." /></div>;
  return (
    <ul className="flex flex-col gap-3" data-testid="my-mandates">
      {list.map((m) => (
        <li key={m.address} className="rounded-[22px] bg-app-tile p-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p className="text-headline-medium text-text-primary">{sol(m.depositLamports, 3)} SOL · {m.shareBps / 100}% share</p>
            <span className={cx("rounded-full px-2.5 py-1 text-caption-1-semibold", m.open ? "bg-up-soft text-up" : "bg-app-tray text-text-secondary")}>{m.open ? (m.joined ? "Trading" : "Waiting for the trader") : "Closed"}</span>
          </div>
          <div className="mt-3 grid grid-cols-2 gap-3 sm:grid-cols-4">
            <Stat k="PnL" v={`${signedPct(m.pnlPct)}`} cls={pnlCls(m.pnlPct)} />
            <Stat k="Trades" v={String(m.trades)} />
            <Stat k="Max drawdown" v={`${m.maxDrawdownPct.toFixed(2)}%`} />
            <Stat k={m.open ? "Ends" : "Closed"} v={m.open ? until(m.expiresAt) : new Date(m.closedAt!).toLocaleDateString()} />
          </div>
          <div className="mt-3 flex flex-wrap gap-2">
            <Button size="small" onClick={() => location.assign(`/m/${m.address}`)}>{m.open ? "Open · close" : "Details"}</Button>
            {m.open && !m.joined && <Button size="small" variant="secondary" leadingIcon={RiLink} onClick={() => void inviteFor(m.address, m.traderKey).then((l) => l ? onInvite({ mandate: m.address, link: l }) : toast.error("The invite key is not on this device", { description: "Close this mandate and create a new one." }))}>Invite link</Button>}
          </div>
        </li>
      ))}
    </ul>
  );
}

function Requests({ list, onFund, onCancel }: { list: LendRequest[] | null; onFund(r: LendRequest): void; onCancel(r: LendRequest): void }) {
  if (!list) return <Skeleton className="h-24 rounded-[22px]" />;
  if (!list.length) return <div className="rounded-[22px] bg-app-tile"><Empty icon={RiMailSendLine} title="No open requests" text="Ask a trader from the showcase. When they accept, you fund the mandate with your SHRINCS key." /></div>;
  return (
    <ul className="flex flex-col gap-3" data-testid="requests">
      {list.map((r) => (
        <li key={r.id} className="flex flex-wrap items-center justify-between gap-3 rounded-[22px] bg-app-tile p-4">
          <div className="min-w-0">
            <p className="text-body-medium text-text-primary">@{r.trader} · {sol(r.amount, 3)} SOL · {r.shareBps / 100}%</p>
            <p className="text-caption-1-regular text-text-secondary">{r.status === "accepted" ? "Accepted: fund it to start" : "Waiting for the trader"} · ends {until(r.rules.expiresAt)}</p>
          </div>
          <div className="flex gap-2">
            {r.status === "accepted" && <Button size="small" onClick={() => onFund(r)}>Fund with SHRINCS</Button>}
            <Button size="small" variant="secondary" onClick={() => onCancel(r)}>Cancel</Button>
          </div>
        </li>
      ))}
    </ul>
  );
}

function NewMandate({ trader, onClose, onDone }: { trader: TraderRow | null; onClose(): void; onDone(invite: { mandate: string; link: string } | null): void }) {
  const w = useWallet();
  const [t, setT] = useState<Terms>(DEFAULT_TERMS);
  const [payout, setPayout] = useState("");
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const set = (p: Partial<Terms>) => setT((x) => ({ ...x, ...p }));
  const spendable = w.balances ? BigInt(w.balances.vault.spendableLamports) : null;
  const res = termsOf(t, spendable);
  const payoutErr = !trader && payout.trim() && !isAddress(payout.trim()) ? "Not a Solana address" : null;
  const err = res.err ?? (!trader && !payout.trim() ? "Enter the trader’s payout address" : payoutErr);
  const submit = async () => {
    if (err || !res.rules) return;
    setBusy(true);
    try {
      if (trader) {
        await api.lend.request({ vault: w.vault!.address, trader: trader.handle, amount: res.amount!.toString(), shareBps: res.shareBps!, rules: res.rules, note });
        toast.success(`Request sent to @${trader.handle}`, { description: "You fund it with your SHRINCS key once they accept." });
        onDone(null);
        return;
      }
      const key = await newInviteKey("Invite");
      const sig = await w.sign({
        title: "Sign the mandate", done: "Mandate created",
        summary: [{ k: "Amount", v: `${t.amountSol} SOL` }, { k: "Trader’s share", v: `${t.sharePct}% of profit above the high-water mark` }, { k: "Paid to", v: short(payout.trim(), 6) }, { k: "Term", v: `${t.days} days` }],
        action: { kind: "create_mandate", key, payout: payout.trim(), amount: res.amount!.toString(), shareBps: res.shareBps!, rules: res.rules },
      });
      if (!sig) return;
      const mandate = new Enshrinc(new PublicKey(w.cfg.programId)).mandatePda(new PublicKey(w.vault!.address), new PublicKey(key)).toBase58();
      const link = await inviteFor(mandate, key);
      onDone(link ? { mandate, link } : null);
    } catch (e) { toast.error("Couldn’t create the mandate", { description: errorText(e) }); }
    finally { setBusy(false); }
  };
  return (
    <Modal isOpen onOpenChange={(o) => !o && onClose()} size="lg">
      <ModalHeader title={trader ? `Ask @${trader.handle} to trade` : "New mandate · invite link"} icon={RiHandCoinLine}
        description={trader ? "They accept, then you fund it with your SHRINCS key." : "You sign it now; the trader gets the key through a link only you can share."} />
      <ModalBody>
        <div className="grid gap-3 sm:grid-cols-2" data-testid="mandate-form">
          <Input label="Amount (SOL)" value={t.amountSol} onChange={(v) => set({ amountSol: v })} inputMode="decimal" hint={spendable !== null ? `Wallet: ${sol(spendable)} SOL` : undefined} />
          <Input label="Trader’s share of profit (%)" value={t.sharePct} onChange={(v) => set({ sharePct: v })} inputMode="decimal" hint="0–50%, only above the high-water mark" />
          <Input label="Term (days)" value={t.days} onChange={(v) => set({ days: v })} inputMode="numeric" />
          <Input label="Max slippage (%)" value={t.slippagePct} onChange={(v) => set({ slippagePct: v })} inputMode="decimal" />
          <Input label="Per-trade limit (SOL)" value={t.perTradeSol} onChange={(v) => set({ perTradeSol: v })} inputMode="decimal" placeholder="= amount" />
          <Input label="Daily limit (SOL)" value={t.dailySol} onChange={(v) => set({ dailySol: v })} inputMode="decimal" placeholder="= amount" />
          {!trader && <div className="sm:col-span-2"><Input label="Trader’s payout address" value={payout} onChange={setPayout} placeholder="Solana address their share is paid to" inputDir="ltr" spellCheck="false" isInvalid={!!payoutErr} hint={payoutErr ?? undefined} /></div>}
          {trader && <div className="sm:col-span-2"><Input label="Note to the trader (optional)" value={note} onChange={(v) => setNote(v.slice(0, 280))} /></div>}
          <div className="flex flex-wrap gap-4 sm:col-span-2" role="group" aria-label="Routes">
            {ROUTES.map(([bit, l]) => <Checkbox key={bit} isSelected={(t.routes & bit) !== 0} onChange={(v) => set({ routes: v ? t.routes | bit : t.routes & ~bit })}>{l}</Checkbox>)}
          </div>
        </div>
        <Callout className="mt-4">The trader can only swap inside the mandate. Nothing can leave it except back to your wallet, and their share, which is paid only when every position is sold and only above the best level the mandate reached before.</Callout>
        {err && t.amountSol && <p role="alert" className="mt-3 text-body-regular text-down">{err}</p>}
      </ModalBody>
      <ModalFooter>
        <Button variant="secondary" onClick={onClose}>Cancel</Button>
        <Button isDisabled={!!err || busy} onClick={() => void submit()} data-testid="mandate-submit">{busy ? "Working…" : trader ? "Send request" : "Review & sign"}</Button>
      </ModalFooter>
    </Modal>
  );
}

function InviteModal({ mandate, link, onClose }: { mandate: string; link: string; onClose(): void }) {
  return (
    <Modal isOpen onOpenChange={(o) => !o && onClose()} size="sm">
      <ModalHeader title="Invite link" icon={RiLink} description="Send it to the trader privately. Anyone with this link can trade this mandate (never withdraw)." />
      <ModalBody>
        <div className="rounded-2xl bg-app-tray p-3"><p className="mono break-all text-caption-1-regular text-text-primary" data-testid="invite-link">{link}</p></div>
        <p className="mt-3 text-caption-1-regular text-text-tertiary">The key is in the part after #, which never reaches our servers. It stays on this device so you can copy the link again until the trader joins. Mandate <CopyText value={mandate} what="Mandate address" label={short(mandate)} /></p>
      </ModalBody>
      <ModalFooter>
        <Button variant="secondary" onClick={onClose}>Done</Button>
        <Button onClick={() => copy(link, "Invite link")}>Copy link</Button>
      </ModalFooter>
    </Modal>
  );
}
