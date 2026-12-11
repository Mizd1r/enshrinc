/* Tier: current tier and progress, the tier table (from the API), buying $ENSHRINC with the Privy
   wallet, and the beta state. */
import { useState } from "react";
import { VersionedTransaction } from "@solana/web3.js";
import { RiCheckLine, RiExternalLinkLine, RiRocket2Line, RiStarSmileLine, RiSubtractLine, RiWallet3Line } from "@remixicon/react";
import { cx } from "@/utils/cx";
import { Button } from "@/components/base/buttons/button";
import { Input } from "@/components/base/input/input";
import { Meter } from "@/components/base/meter/meter";
import { toast } from "@/components/base/toast/toast";
import { useWallet } from "../lib/wallet.tsx";
import { useAccount } from "../lib/account.tsx";
import { api, errorText } from "../lib/api.ts";
import { b64 } from "../lib/keystore.ts";
import { explorer, fromBase, short, toBase, usd } from "../lib/format.ts";
import { verifyUrl } from "../lib/router.ts";
import { Callout, H2, PageHead, Panel, Row, Tray } from "../ui/kit.tsx";

const FEATURE_NAMES: Record<string, string> = { lend: "Lend your bag", stealth: "Stealth" };

export default function Tier() {
  const w = useWallet();
  const acc = useAccount();
  const t = w.me.tier;
  const tiers = w.cfg.tiers;
  const features = [...new Set(tiers.flatMap((x) => Object.keys(x.features)))];
  const payer = acc.wallets.find((x) => x.address === w.me.user.wallet) ?? null;
  const sym = w.cfg.token.symbol;
  const beta = t.beta || w.cfg.beta || !w.cfg.token.ca;
  const [amt, setAmt] = useState("0.1");
  const [quote, setQuote] = useState<{ tx: string; out: string; impact: number } | null>(null);
  const [busy, setBusy] = useState<"quote" | "send" | null>(null);
  const [err, setErr] = useState<string | null>(null);

  const getQuote = async () => {
    setBusy("quote"); setErr(null);
    try { const r = await api.tokenBuy(toBase(amt, 9).toString()); setQuote({ tx: r.transaction, out: r.outAmount, impact: r.priceImpactPct }); }
    catch (e) { setErr(errorText(e)); } finally { setBusy(null); }
  };
  const buy = async () => {
    if (!quote || !payer) return;
    setBusy("send"); setErr(null);
    try {
      const raw = Uint8Array.from(atob(quote.tx), (c) => c.charCodeAt(0));
      const tx = VersionedTransaction.deserialize(raw);
      if (tx.message.staticAccountKeys[0].toBase58() !== payer.address) throw new Error("Refused to sign: the purchase is not paid from your Privy wallet");
      const signed = await payer.signTransaction(raw);
      const r = await api.tokenSend(b64(signed));
      setQuote(null);
      toast.success("Bought.", { description: "Your tier updates as soon as the tokens arrive.", actions: [{ label: "View transaction", onClick: () => window.open(explorer(w.cfg.network, "tx", r.signature), "_blank", "noopener") }] });
      // holdings are re-read right away; the chain may need a few seconds to settle
      for (let i = 0; i < 6; i++) { await new Promise((res) => setTimeout(res, 2500)); const m = await w.reloadMe(true); if (m.tier.holdings && m.tier.holdings.amount !== t.holdings?.amount) break; }
    } catch (e) { setErr(errorText(e)); } finally { setBusy(null); }
  };

  const held = t.holdings?.usd ?? 0;
  const nextNeed = t.next ? held + t.next.usdMissing : null;
  return (
    <div className="screen-in">
      <PageHead title="Tier" sub={`Your tier is set by the $${sym} on your Privy login wallet. It changes fees and key limits.`} />
      <Panel>
        <div className="grid gap-4 lg:grid-cols-[420px_1fr]">
          <div className="flex flex-col gap-4">
            <Tray>
              <div className="rounded-[22px] bg-app-tile p-5">
                <div className="flex items-center justify-between">
                  <span className="grid size-12 place-items-center rounded-full bg-accent-100 text-accent-700"><RiStarSmileLine className="size-6" /></span>
                  <span className="rounded-full bg-app-tray px-3 py-1 text-caption-1-medium text-text-secondary">{beta ? "Beta: set by Enshrinc" : "Current tier"}</span>
                </div>
                <p className="mt-6 text-headline-regular text-text-secondary">Your tier</p>
                <p className="font-display mt-1 text-[44px] font-semibold leading-[52px] text-text-primary">{t.tier.name}</p>
                <p className="mt-1 text-body-regular text-text-secondary">{t.tier.maxSessionKeys} active session key{t.tier.maxSessionKeys === 1 ? "" : "s"} · {(t.tier.feeBps / 100).toFixed(2)}% platform fee per trade</p>
                {!beta && (
                  <div className="mt-4">
                    <div className="mb-1.5 flex justify-between gap-2 text-body-regular"><span className="text-text-secondary">${sym} held</span><span className="num text-text-primary">{usd(held)}{nextNeed !== null && t.next && <span className="text-text-tertiary"> / {usd(nextNeed)} for {t.next.tier.name}</span>}</span></div>
                    <Meter aria-label="Progress to next tier" value={nextNeed ? Math.min(100, (held / nextNeed) * 100) : 100} />
                    {t.next && <p className="mt-2 text-caption-1-regular text-text-tertiary">Hold {usd(t.next.usdMissing)} more ${sym} on your Privy wallet{payer ? ` (${short(payer.address)})` : ""} for {t.next.tier.name}. Tiers use the current USD value, with no averaging.</p>}
                  </div>
                )}
              </div>
            </Tray>
            <Tray>
              {beta ? (
                <div className="flex flex-col items-center gap-3 rounded-[22px] bg-app-tile px-6 py-10 text-center">
                  <span className="grid size-14 place-items-center rounded-full bg-accent-100 text-accent-700"><RiRocket2Line className="size-7" /></span>
                  <p className="text-title-3-medium text-text-primary">Token launching soon</p>
                  <p className="max-w-xs text-body-regular text-text-secondary">During the beta everyone uses the tier set by Enshrinc. Buying ${sym} opens here when the token is live.</p>
                </div>
              ) : (
                <div className="rounded-[22px] bg-app-tile p-5">
                  <p className="text-[22px] leading-7 text-text-primary">Buy ${sym}</p>
                  <p className="mt-1 text-body-regular text-text-secondary">Swaps SOL from your Privy wallet{payer ? ` (${short(payer.address)})` : ""} through Jupiter. The new tier applies as soon as the tokens arrive.</p>
                  <div className="mt-4 grid grid-cols-4 gap-2">
                    {["0.1", "0.5", "1", "2"].map((v) => <button type="button" key={v} onClick={() => { setAmt(v); setQuote(null); }} className={cx("h-9 rounded-full text-body-medium", amt === v ? "bg-app-ink text-app-panel" : "bg-app-tray text-text-primary hover:bg-background-primary-hover")}>{v} SOL</button>)}
                  </div>
                  <div className="mt-3 flex items-end gap-2">
                    <Input label="Amount (SOL)" value={amt} onChange={(v) => { setAmt(v); setQuote(null); }} inputMode="decimal" className="flex-1" />
                    <Button variant="secondary" className="h-10" disabled={busy !== null || !amt} onClick={() => void getQuote()}>{busy === "quote" ? "Quoting…" : "Get quote"}</Button>
                  </div>
                  {quote && (
                    <div className="screen-in mt-4 rounded-2xl bg-app-tray px-4 py-1">
                      <Row k="You get about" v={`${fromBase(quote.out, 6)} $${sym}`} />
                      <Row k="Price impact" v={`${quote.impact.toFixed(2)}%`} />
                      <Row k="Paid from" v={payer ? `Privy wallet · ${short(payer.address)}` : "—"} />
                    </div>
                  )}
                  {!payer && <Callout tone="warn" className="mt-4">Your Privy wallet is not connected yet.</Callout>}
                  {err && <Callout tone="error" className="mt-4">{err}</Callout>}
                  <Button className="mt-4 h-12 w-full rounded-full" leadingIcon={RiWallet3Line} disabled={!quote || !payer || busy !== null} onClick={() => void buy()}>{busy === "send" ? "Buying…" : "Buy with Privy wallet"}</Button>
                  <p className="mt-3 text-caption-1-regular text-text-tertiary">${sym} gives access to features. No staking, no voting, no fee sharing, and no promise of a return.</p>
                </div>
              )}
            </Tray>
          </div>
          <Tray>
            <H2 className="mb-4">Tiers</H2>
            <div className="overflow-x-auto rounded-[22px] bg-app-tile">
              <table className="w-full min-w-[560px] text-left">
                <thead>
                  <tr className="border-b border-app-line">
                    <th className="p-5 text-body-regular font-normal text-text-secondary">Needed on Privy wallet</th>
                    {tiers.map((x) => (
                      <th key={x.id} className={cx("p-5 align-bottom", x.id === t.tier.id && "bg-accent-50")}>
                        <span className="block text-title-3-medium text-text-primary">{x.name}{x.id === t.tier.id && <span className="ml-2 rounded-md bg-accent-500 px-1.5 py-0.5 align-middle text-caption-2-semibold text-white">You</span>}</span>
                        <span className="num block text-body-regular font-normal text-text-secondary">{x.minUsd > 0 ? `≈ ${usd(x.minUsd, { compact: true })}` : "—"}</span>
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  <tr className="border-b border-app-line"><td className="p-5 text-body-regular text-text-primary">Enshrinc wallet, SHRINCS withdrawals</td>{tiers.map((x) => <td key={x.id} className={cx("p-5", x.id === t.tier.id && "bg-accent-50")}><RiCheckLine className="size-5 text-up" aria-label="yes" /></td>)}</tr>
                  <tr className="border-b border-app-line"><td className="p-5 text-body-regular text-text-primary">Active session keys</td>{tiers.map((x) => <td key={x.id} className={cx("num p-5 text-headline-regular text-text-primary", x.id === t.tier.id && "bg-accent-50")}>{x.maxSessionKeys}</td>)}</tr>
                  <tr className={cx(features.length > 0 && "border-b border-app-line")}><td className="p-5 text-body-regular text-text-primary">Platform fee per trade</td>{tiers.map((x) => <td key={x.id} className={cx("num p-5 text-headline-regular text-text-primary", x.id === t.tier.id && "bg-accent-50")}>{(x.feeBps / 100).toFixed(2)}%</td>)}</tr>
                  {features.map((f) => (
                    <tr key={f} className="border-b border-app-line last:border-0"><td className="p-5 text-body-regular text-text-primary">{FEATURE_NAMES[f] ?? f}</td>{tiers.map((x) => <td key={x.id} className={cx("p-5", x.id === t.tier.id && "bg-accent-50")}>{x.features[f] ? <RiCheckLine className="size-5 text-up" aria-label="yes" /> : <RiSubtractLine className="size-5 text-text-disabled" aria-label="no" />}</td>)}</tr>
                  ))}
                </tbody>
              </table>
            </div>
            <p className="mt-4 flex flex-wrap items-center gap-1.5 text-caption-1-regular text-text-tertiary">Values are set by Enshrinc and may change. The fee can never exceed 1%: it’s capped in the program. <a className="inline-flex items-center gap-0.5 text-accent-600" href={verifyUrl(w.cfg.programId)} target="_blank" rel="noopener noreferrer">Verified build<RiExternalLinkLine className="size-3" /></a></p>
          </Tray>
        </div>
      </Panel>
    </div>
  );
}
