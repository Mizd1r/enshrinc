// Public coin page of Enshrinc Launch (/c/<mint>, no login): the dev wallet's on-chain rules,
// what the dev sold, every transaction. Shareable on X (the API serves this URL with OG tags).
import { useEffect, useState } from "react";
import { api, errorText, type Config, type PublicLaunch } from "../lib/api.ts";
import { explorer, fromBase, short } from "../lib/format.ts";
import { Badge, Copy, Notice, Skeleton, TokenIcon } from "../ui/kit.tsx";

const DEC = 6; // pump.fun coins
const pctOf = (v: string, supply: string) => (BigInt(supply) > 0n ? (Number((BigInt(v) * 1_000_000n) / BigInt(supply)) / 10_000) : 0);
const fmtPct = (x: number) => `${x < 0.01 && x > 0 ? "<0.01" : x.toLocaleString("en-US", { maximumFractionDigits: 2 })}%`;
const KIND: Record<string, string> = { launch: "Launch + first buy", buy: "Dev buy", sell: "Dev sell", withdraw: "Dev withdrawal", tighten: "Rules tightened", claim: "Fees claimed", other: "Other" };

export function Coin({ mint, cfg }: { mint: string; cfg: Config }) {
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
  return (
    <div className="app">
      <header className="top"><a href="/" className="logo" aria-label="Enshrinc"><img src="/logo.svg" alt="Enshrinc" width={132} height={28} /></a><div className="grow" /><a className="btn btn-ghost" href="/">Open Enshrinc</a></header>
      <main>
        <div className="page coin-page">
          {err ? <Notice kind="error">{err}</Notice> : !d ? <section className="card"><Skeleton h={220} /></section> : (
            <>
              <section className="card coin-hero">
                <div className="row">
                  <TokenIcon src={d.image} symbol={d.symbol} size={72} />
                  <div className="grow">
                    <h1 className="coin-title">{d.name} <span className="muted">${d.symbol}</span></h1>
                    <div className="row wrap"><Badge tone="ok">dev wallet is enshrinc'd</Badge><span className="mono small muted">{short(mint, 6)}</span><Copy text={mint} label="Copy CA" /></div>
                  </div>
                </div>
                {d.description && <p className="lead">{d.description}</p>}
                <div className="row wrap">
                  <a className="btn btn-primary" href={`https://x.com/intent/post?text=${encodeURIComponent(tweet)}&url=${encodeURIComponent(url)}`} target="_blank" rel="noopener noreferrer">Share on X</a>
                  <Copy text={url} label="Copy link" />
                  <a className="btn btn-ghost" href={d.pumpUrl} target="_blank" rel="noopener noreferrer">pump.fun</a>
                  {d.links.website && <a className="link" href={d.links.website} target="_blank" rel="noopener noreferrer">Website</a>}
                  {d.links.twitter && <a className="link" href={d.links.twitter} target="_blank" rel="noopener noreferrer">X</a>}
                  {d.links.telegram && <a className="link" href={d.links.telegram} target="_blank" rel="noopener noreferrer">Telegram</a>}
                </div>
              </section>

              <div className="grid2">
                <section className="card">
                  <h3>The dev's rules</h3>
                  <ul className="ticks">
                    <li>The dev wallet is the coin's creator on pump.fun, and it is an Enshrinc wallet: it held the coin from the first block.</li>
                    <li>It can sell at most <b>{d.rules.sellBpsPerDay / 100}% of supply per day</b>{d.rules.noWithdraw ? "." : " (withdrawals count toward the same limit)."}</li>
                    <li>{d.rules.noWithdraw ? <><b>Its tokens can't be withdrawn</b> to another wallet.</> : "Withdrawals are allowed within the daily limit."}</li>
                    <li>The rules are stored on chain in the Enshrinc program. Nobody can loosen them, not the dev and not Enshrinc. They can only get stricter.</li>
                    {d.buybackBps !== null && <li>{d.buybackBps / 100}% of the creator fees buy back and burn $ENSHRINC.</li>}
                  </ul>
                  <p className="muted small">Covers the dev's Enshrinc wallet only. Coins the dev bought from other wallets are not covered.</p>
                </section>
                <section className="card">
                  <h3>What the dev did</h3>
                  <dl className="kv">
                    <dt>Dev holds</dt><dd>{fromBase(d.devHolding, DEC, 0)} <span className="muted">({fmtPct(pctOf(d.devHolding, d.supply))})</span></dd>
                    <dt>Sold / moved out today</dt><dd>{fmtPct(pctOf(d.sold.today, d.supply))} <span className="muted">of {d.rules.sellBpsPerDay / 100}%</span></dd>
                    <dt>Sold / moved out in total</dt><dd>{fromBase(d.sold.total, DEC, 0)} <span className="muted">({fmtPct(pctOf(d.sold.total, d.supply))})</span></dd>
                    <dt>Launched</dt><dd>{new Date(d.createdAt * 1000).toLocaleString()}</dd>
                    <dt>Dev wallet</dt><dd className="row"><span className="mono">{short(d.devWallet, 6)}</span><a href={explorer(cfg.network, "account", d.devWallet)} target="_blank" rel="noopener noreferrer">Solscan</a></dd>
                    {d.market && <><dt>Trading on</dt><dd>{d.market.venue}</dd></>}
                  </dl>
                </section>
              </div>

              <section className="card">
                <h3>Dev wallet transactions</h3>
                {d.events.length === 0 ? <p className="muted">No transactions yet.</p> : (
                  <div className="table-wrap">
                    <table className="table">
                      <thead><tr><th>When</th><th>What</th><th className="r">Tokens</th><th className="r">% supply</th><th /></tr></thead>
                      <tbody>
                        {d.events.map((e) => {
                          const t = BigInt(e.tokenDelta);
                          const abs = (t < 0n ? -t : t).toString();
                          return (
                            <tr key={e.signature}>
                              <td>{e.time ? new Date(e.time * 1000).toLocaleString() : "—"}</td>
                              <td>{KIND[e.kind] ?? e.kind}</td>
                              <td className={`r ${t < 0n ? "down" : t > 0n ? "up" : ""}`}>{t === 0n ? "—" : `${t < 0n ? "−" : "+"}${fromBase(abs, DEC, 0)}`}</td>
                              <td className="r">{t === 0n ? "" : fmtPct(pctOf(abs, d.supply))}</td>
                              <td className="r"><a href={explorer(cfg.network, "tx", e.signature)} target="_blank" rel="noopener noreferrer">Tx</a></td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                )}
              </section>
            </>
          )}
        </div>
      </main>
      <footer className="foot muted small">Enshrinc Launch · rules enforced by the Enshrinc program <a href={explorer(cfg.network, "account", cfg.programId)} target="_blank" rel="noopener noreferrer">{short(cfg.programId, 4)}</a> · <a href="https://github.com/Mizd1r/enshrinc" target="_blank" rel="noopener noreferrer">Source</a></footer>
    </div>
  );
}
