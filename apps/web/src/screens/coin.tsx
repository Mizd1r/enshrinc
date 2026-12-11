/* Public coin page of Enshrinc Launch (/c/<mint>, no login): the dev wallet's on-chain rules, what
   the dev sold, every transaction. Shareable on X (the API serves this URL with OG tags). */
import { useEffect, useState } from "react";
import { RiExternalLinkLine, RiFileCopyLine, RiLock2Line, RiShareLine, RiTwitterXLine } from "@remixicon/react";
import { cx } from "@/utils/cx";
import { Button } from "@/components/base/buttons/button";
import { Meter } from "@/components/base/meter/meter";
import { Skeleton } from "@/components/base/skeleton/skeleton";
import { Toaster } from "@/components/base/toast/toast";
import { api, errorText, type Config, type PublicLaunch } from "../lib/api.ts";
import { explorer, fromBase, short } from "../lib/format.ts";
import { GITHUB_URL, verifyUrl } from "../lib/router.ts";
import { Callout, CopyText, ExtLink, H2, Mark, Row, TokenIcon, Tray, copy } from "../ui/kit.tsx";
import { Logo } from "../ui/frame.tsx";

const DEC = 6; // pump.fun coins
const pctOf = (v: string, supply: string) => (BigInt(supply) > 0n ? Number((BigInt(v) * 1_000_000n) / BigInt(supply)) / 10_000 : 0);
const fmtPct = (x: number) => `${x < 0.01 && x > 0 ? "<0.01" : x.toLocaleString("en-US", { maximumFractionDigits: 2 })}%`;
const KIND: Record<string, string> = { launch: "Launch + first buy", buy: "Dev buy", sell: "Dev sell", withdraw: "Dev withdrawal", tighten: "Rules tightened", claim: "Fees claimed", other: "Other" };

export default function Coin({ mint, cfg }: { mint: string; cfg: Config }) {
  const [d, setD] = useState<PublicLaunch | null>(null);
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => {
    let live = true;
    const load = () => api.publicLaunch(mint).then((x) => live && (setD(x), setErr(null)), (e) => live && setErr(errorText(e)));
    void load();
    const t = setInterval(load, 30_000);
    return () => { live = false; clearInterval(t); };
  }, [mint]);
  useEffect(() => { if (d?.symbol) document.title = `$${d.symbol}: dev wallet is enshrinc'd`; }, [d?.symbol]);

  const url = `${location.origin}/c/${mint}`;
  const tweet = d ? `$${d.symbol} dev wallet is enshrinc'd: max ${d.rules.sellBpsPerDay / 100}% of supply sold per day${d.rules.noWithdraw ? ", tokens can't be withdrawn" : ""}. On-chain, can only get stricter.` : "";
  const soldToday = d ? pctOf(d.sold.today, d.supply) : 0;
  return (
    <div className="mx-auto min-h-dvh max-w-[1680px]">
      <header className="flex items-center justify-between gap-4 px-4 pb-2 pt-4 sm:px-8 sm:pt-7">
        <Logo />
        <a href="/login" className="grid h-11 place-items-center rounded-full bg-accent-500 px-5 text-[17px] text-white hover:bg-accent-600">Open Enshrinc</a>
      </header>
      <main className="px-0 pt-6 sm:pt-10">
        <div className="rounded-t-[36px] bg-app-panel px-3 pb-6 pt-3 sm:px-4 sm:pt-4 lg:mx-3 lg:rounded-[36px]">
          {err ? <Callout tone="error">{err}</Callout> : !d ? <Skeleton className="h-80 rounded-[28px]" /> : (
            <div className="grid gap-4 lg:grid-cols-[1fr_380px]">
              <div className="flex min-w-0 flex-col gap-4">
                <Tray>
                  <div className="overflow-hidden rounded-[22px] bg-app-tile">
                    <div className="relative h-40 bg-[radial-gradient(120%_140%_at_20%_0%,#ac7ffb,#5e25e4_45%,#0a002d)]">
                      <span className="absolute bottom-4 left-5 inline-flex items-center gap-1.5 rounded-full bg-app-ink px-3 py-1 text-caption-1-semibold text-app-panel"><Mark className="size-3.5 text-accent-400" />dev wallet is enshrinc’d</span>
                    </div>
                    <div className="flex flex-wrap items-end gap-4 px-5 pb-5 pt-4">
                      <div className="relative -mt-14 rounded-3xl ring-4 ring-app-tile"><TokenIcon src={d.image} mint={mint} symbol={d.symbol} size={96} className="rounded-3xl" /></div>
                      <div className="min-w-0 flex-1">
                        <h1 className="truncate text-[28px] leading-9 text-text-primary">{d.name} <span className="text-text-secondary">${d.symbol}</span></h1>
                        <p className="flex flex-wrap items-center gap-2 text-body-regular text-text-secondary">Launched {new Date(d.createdAt * 1000).toLocaleDateString()} · <CopyText value={mint} what="Contract address" label={<span className="mono">CA {short(mint, 4)}</span>} /></p>
                      </div>
                      <div className="flex flex-wrap gap-2">
                        <Button className="h-11 rounded-full" leadingIcon={RiTwitterXLine} onClick={() => window.open(`https://x.com/intent/post?text=${encodeURIComponent(tweet)}&url=${encodeURIComponent(url)}`, "_blank", "noopener")}>Share on X</Button>
                        <Button variant="secondary" className="h-11 rounded-full" leadingIcon={RiShareLine} onClick={() => copy(url, "Link")}>Copy link</Button>
                        <Button variant="secondary" className="h-11 rounded-full" leadingIcon={RiExternalLinkLine} onClick={() => window.open(d.pumpUrl, "_blank", "noopener")}>pump.fun</Button>
                      </div>
                    </div>
                    {d.description && <p className="break-anywhere px-5 pb-5 text-body-regular text-text-secondary">{d.description}</p>}
                    {(d.links.website || d.links.twitter || d.links.telegram) && (
                      <p className="flex gap-4 px-5 pb-5 text-body-medium text-accent-600">
                        <ExtLink href={d.links.website}>Website</ExtLink><ExtLink href={d.links.twitter}>X</ExtLink><ExtLink href={d.links.telegram}>Telegram</ExtLink>
                      </p>
                    )}
                  </div>
                  <div className="mt-4 grid gap-3 sm:grid-cols-3">
                    <div className="rounded-[20px] bg-app-tile p-4"><p className="text-body-regular text-text-secondary">Dev sold today</p><p className="num mt-1 text-[22px] text-text-primary">{fmtPct(soldToday)} <span className="text-body-regular text-text-tertiary">/ {d.rules.sellBpsPerDay / 100}%</span></p><Meter className="mt-2" aria-label="Dev sold today" value={d.rules.sellBpsPerDay ? Math.min(100, (soldToday / (d.rules.sellBpsPerDay / 100)) * 100) : 0} /></div>
                    <div className="rounded-[20px] bg-app-tile p-4"><p className="text-body-regular text-text-secondary">Dev holds</p><p className="num mt-1 text-[22px] text-text-primary">{fmtPct(pctOf(d.devHolding, d.supply))}</p><p className="num text-caption-1-regular text-text-tertiary">{fromBase(d.devHolding, DEC, 0)} tokens</p></div>
                    <div className="rounded-[20px] bg-app-tile p-4"><p className="text-body-regular text-text-secondary">Sold / moved out, total</p><p className="num mt-1 text-[22px] text-text-primary">{fmtPct(pctOf(d.sold.total, d.supply))}</p><p className="num text-caption-1-regular text-text-tertiary">{fromBase(d.sold.total, DEC, 0)} tokens</p></div>
                  </div>
                </Tray>
                <Tray>
                  <H2 className="mb-4">Dev wallet transactions</H2>
                  <div className="overflow-x-auto rounded-[20px] bg-app-tile">
                    {d.events.length === 0 ? <p className="p-5 text-body-regular text-text-secondary">No transactions yet.</p> : (
                      <table className="w-full min-w-[560px] text-left">
                        <thead><tr className="border-b border-app-line text-body-regular text-text-secondary"><th className="p-4 font-normal">When</th><th className="p-4 font-normal">What</th><th className="p-4 text-right font-normal">Tokens</th><th className="p-4 text-right font-normal">% supply</th><th className="p-4" /></tr></thead>
                        <tbody>
                          {d.events.map((e) => {
                            const t = BigInt(e.tokenDelta);
                            const abs = (t < 0n ? -t : t).toString();
                            return (
                              <tr key={e.signature} className="border-b border-app-line last:border-0">
                                <td className="p-4 text-text-secondary">{e.time ? new Date(e.time * 1000).toLocaleString() : "—"}</td>
                                <td className="p-4 text-text-primary">{KIND[e.kind] ?? e.kind}</td>
                                <td className={cx("num p-4 text-right", t < 0n ? "text-down" : t > 0n ? "text-up" : "text-text-tertiary")}>{t === 0n ? "—" : `${t < 0n ? "−" : "+"}${fromBase(abs, DEC, 0)}`}</td>
                                <td className="num p-4 text-right text-text-primary">{t === 0n ? "" : fmtPct(pctOf(abs, d.supply))}</td>
                                <td className="p-4 text-right"><a className="inline-flex items-center gap-1 text-accent-600" href={explorer(cfg.network, "tx", e.signature)} target="_blank" rel="noopener noreferrer">Tx<RiExternalLinkLine className="size-3.5" /></a></td>
                              </tr>
                            );
                          })}
                        </tbody>
                      </table>
                    )}
                  </div>
                </Tray>
              </div>
              <Tray className="lg:self-start">
                <H2 className="mb-3">The dev’s rules</H2>
                <div className="rounded-[20px] bg-app-tile px-4 py-1">
                  <Row k="Sell limit" v={`${d.rules.sellBpsPerDay / 100}% of supply / day`} />
                  <Row k="Withdraw tokens" v={d.rules.noWithdraw ? <span className="inline-flex items-center gap-1"><RiLock2Line className="size-4" />Never</span> : "Within the limit"} />
                  {d.market && <Row k="Trading on" v={d.market.venue} />}
                  <Row k="Dev wallet" v={<a className="inline-flex items-center gap-1 mono text-accent-600" href={explorer(cfg.network, "account", d.devWallet)} target="_blank" rel="noopener noreferrer">{short(d.devWallet, 4)}<RiExternalLinkLine className="size-3.5" /></a>} />
                  <Row k="Program" v={<a className="inline-flex items-center gap-1 text-accent-600" href={verifyUrl(cfg.programId)} target="_blank" rel="noopener noreferrer">verified build<RiExternalLinkLine className="size-3.5" /></a>} />
                </div>
                <ul className="mt-4 flex flex-col gap-2.5 text-body-regular text-text-secondary">
                  <li>The dev wallet is the coin’s creator on pump.fun and an Enshrinc wallet: it held the coin from the first block.</li>
                  <li>The rules live on chain in the Enshrinc program. Nobody can loosen them, not the dev and not Enshrinc. They can only get stricter.</li>
                  {d.buybackBps !== null && <li>{d.buybackBps / 100}% of the creator fees buy back and burn $ENSHRINC.</li>}
                  <li className="text-caption-1-regular text-text-tertiary">Covers the dev’s Enshrinc wallet only. Coins the dev bought from other wallets are not covered.</li>
                </ul>
                <Button variant="secondary" className="mt-4 h-11 w-full rounded-full" leadingIcon={RiFileCopyLine} onClick={() => copy(mint, "Contract address")}>Copy CA</Button>
              </Tray>
            </div>
          )}
        </div>
      </main>
      <footer className="flex flex-wrap items-center justify-between gap-3 px-4 pb-8 pt-6 text-caption-1-regular text-text-tertiary sm:px-8">
        <span>Enshrinc Launch · rules enforced by the Enshrinc program</span>
        <span className="flex gap-4"><a href={verifyUrl(cfg.programId)} target="_blank" rel="noopener noreferrer" className="hover:text-text-primary">Program {short(cfg.programId, 4)}</a><a href={GITHUB_URL} target="_blank" rel="noopener noreferrer" className="hover:text-text-primary">Source</a></span>
      </footer>
      <Toaster />
    </div>
  );
}
