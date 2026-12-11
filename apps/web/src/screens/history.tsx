/* History: every operation with its transaction, filter by type and session key, Load more, CSV. */
import { lazy, Suspense, useEffect, useMemo, useState } from "react";
import { RiDownload2Line, RiExternalLinkLine, RiInboxLine } from "@remixicon/react";
import { cx } from "@/utils/cx";
import { Select, SelectItem } from "@/components/base/select/select";
import { SegmentedControl, SegmentedControlItem } from "@/components/base/segmented-control/segmented-control";
import { Button } from "@/components/base/buttons/button";
import { Skeleton } from "@/components/base/skeleton/skeleton";
import { useWallet } from "../lib/wallet.tsx";
import { api, errorText, type HistoryEvent } from "../lib/api.ts";
import { ago, explorer, short } from "../lib/format.ts";
import { useTokens } from "../lib/tokens.ts";
import { KIND_ICON, KIND_TONE, download, eventAmount, eventDetail, eventSym, eventTitle, eventsCsv } from "../lib/events.ts";
import { Callout, Empty, PageHead, Panel, Tray, usePoll } from "../ui/kit.tsx";

const OrdersList = lazy(() => import("./orders.tsx").then((m) => ({ default: m.OrdersList })));
const KINDS: [string, string][] = [["", "All"], ["deposit", "Deposits"], ["withdraw", "Withdrawals"], ["swap", "Trades"], ["session_create", "Keys"], ["rejected", "Rejected"]];

export default function History() {
  const w = useWallet();
  const v = w.vault!.address;
  const [kind, setKind] = useState("");
  const [key, setKey] = useState("all");
  const [items, setItems] = useState<HistoryEvent[] | null>(null);
  const [next, setNext] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => { setItems(null); setNext(null); }, [v, kind]);
  // refresh the newest page; older pages loaded with "Load more" stay as they are
  usePoll(() => {
    if (kind === "orders") return;
    api.history(v, { limit: 50, kind: kind || undefined }).then((r) => {
      setItems((p) => {
        if (!p || p.length <= 50) { setNext(r.next); return r.items; }
        const top = Math.max(...p.map((e) => e.id));
        return [...r.items.filter((e) => e.id > top), ...p];
      });
      setErr(null);
    }, (e) => { setErr(errorText(e)); setItems((p) => p ?? []); });
  }, 10_000, [v, kind]);
  const more = async () => {
    setBusy(true);
    try { const r = await api.history(v, { limit: 50, kind: kind || undefined, before: next ?? undefined }); setItems((p) => [...(p ?? []), ...r.items]); setNext(r.next); }
    catch (e) { setErr(errorText(e)); } finally { setBusy(false); }
  };
  const shown = useMemo(() => (items ?? []).filter((e) => key === "all" || e.sessionKey === key), [items, key]);
  const keys = [...new Set((items ?? []).map((e) => e.sessionKey).filter((x): x is string => !!x))];
  const tokens = useTokens(shown.map((e) => e.mint));
  return (
    <div className="screen-in">
      <PageHead title="History" sub="Deposits, withdrawals, trades and key changes, each with its transaction."
        right={<Button variant="secondary" className="h-12 rounded-full px-4" leadingIcon={RiDownload2Line} disabled={shown.length === 0} onClick={() => download(`enshrinc-history-${v.slice(0, 6)}.csv`, eventsCsv(shown, tokens))}>Export CSV</Button>} />
      <Panel>
        <Tray>
          <div className="mb-4 flex flex-wrap items-center gap-3">
            <div className="max-w-full overflow-x-auto">
              <SegmentedControl aria-label="Type" selectedKeys={[kind || "all"]} onSelectionChange={(k) => { const x = [...k][0]; if (x !== undefined) setKind(x === "all" ? "" : String(x)); }}>
                {[...KINDS, ...(w.cfg.features.orders ? [["orders", "Orders"] as [string, string]] : [])].map(([k, l]) => <SegmentedControlItem key={k || "all"} id={k || "all"}>{l}</SegmentedControlItem>)}
              </SegmentedControl>
            </div>
            {keys.length > 0 && (
              <Select aria-label="Filter by session key" selectedKey={key} onSelectionChange={(k) => setKey(String(k))} className="ml-auto" triggerClassName="min-w-48 rounded-full">
                {[<SelectItem key="all" id="all" textValue="All keys">All keys</SelectItem>, ...keys.map((k) => <SelectItem key={k} id={k} textValue={short(k)}>Key {short(k)}</SelectItem>)]}
              </Select>
            )}
          </div>
          {kind === "orders" ? <Suspense fallback={<Skeleton className="h-60" />}><OrdersList which="done" title="Filled, cancelled and failed orders" /></Suspense> : <>
          {err && <Callout tone="error" className="mb-4">{err}</Callout>}
          <div className="overflow-x-auto rounded-[20px] bg-app-tile">
            {!items ? <Skeleton className="h-60" /> : shown.length === 0 ? <Empty icon={RiInboxLine} title="Nothing here yet." /> : (
              <table className="events w-full min-w-[760px] text-left" aria-label="History">
                <thead>
                  <tr className="border-b border-app-line text-body-regular text-text-secondary">
                    <th className="px-4 py-3 font-normal">Operation</th><th className="px-4 py-3 font-normal">Amount</th><th className="px-4 py-3 font-normal">Signed by</th>
                    <th className="px-4 py-3 font-normal">Status</th><th className="px-4 py-3 font-normal">Time</th><th className="px-4 py-3 font-normal">Transaction</th>
                  </tr>
                </thead>
                <tbody>
                  {shown.map((e) => {
                    const I = KIND_ICON(e);
                    const amt = eventAmount(e, tokens);
                    const detail = eventDetail(e);
                    return (
                      <tr key={e.id} className="border-b border-app-line last:border-0">
                        <td className="px-4 py-3">
                          <span className="flex items-center gap-3">
                            <span className={cx("grid size-9 shrink-0 place-items-center rounded-full", KIND_TONE(e))}><I className="size-[18px]" /></span>
                            <span className="min-w-0">
                              <span className="kind block text-body-medium text-text-primary">{eventTitle(e, eventSym(e, tokens))}</span>
                              {detail && <span className="block max-w-[260px] truncate text-caption-1-regular text-text-tertiary" title={detail}>{detail}</span>}
                            </span>
                          </span>
                        </td>
                        <td className="px-4 py-3"><span className="num block max-w-[200px] truncate text-text-primary">{amt.main}</span>{amt.sub && <span className="num block text-caption-1-regular text-text-tertiary">{amt.sub}</span>}</td>
                        <td className="px-4 py-3">{e.sessionKey ? <span className="mono text-text-primary">Key {short(e.sessionKey)}</span> : <span className="text-text-tertiary">{e.kind === "deposit" ? "—" : "SHRINCS"}</span>}</td>
                        <td className="px-4 py-3"><span className={cx("inline-flex items-center gap-1.5 rounded-full px-2 py-0.5 text-caption-1-semibold", e.ok ? "bg-up-soft text-up" : "bg-down-soft text-down")}><span className="size-1.5 rounded-full bg-current" />{e.ok ? "Confirmed" : "Failed"}</span></td>
                        <td className="px-4 py-3"><span className="text-text-secondary" title={new Date(e.time).toLocaleString()}>{ago(e.time)}</span></td>
                        <td className="px-4 py-3">{e.signature ? <a className="inline-flex items-center gap-1 mono text-accent-600 hover:text-accent-700" href={explorer(w.cfg.network, "tx", e.signature)} target="_blank" rel="noopener noreferrer">{short(e.signature, 4)}<RiExternalLinkLine className="size-3.5" /></a> : <span className="text-text-tertiary">—</span>}</td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            )}
          </div>
          {next !== null && items && (
            <div className="mt-4 flex justify-center">
              <Button variant="secondary" className="h-11 rounded-full px-6" disabled={busy} onClick={() => void more()}>{busy ? "Loading…" : "Load more"}</Button>
            </div>
          )}
          </>}
        </Tray>
      </Panel>
    </div>
  );
}
