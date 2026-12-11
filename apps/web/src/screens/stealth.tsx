/* Stealth (hidden update, shown only when switched on): trades go out from rotating sub-wallets of the
   same program instead of one address. Honest about what it hides and what it does not. Pro only. */
import { useCallback, useEffect, useState } from "react";
import { RiSpyLine, RiStarSmileLine, RiArrowGoBackLine, RiExternalLinkLine } from "@remixicon/react";
import { Switch } from "@/components/base/switch/switch";
import { Button } from "@/components/base/buttons/button";
import { Skeleton } from "@/components/base/skeleton/skeleton";
import { toast } from "@/components/base/toast/toast";
import { useWallet } from "../lib/wallet.tsx";
import { api, errorText, type StealthStatus } from "../lib/api.ts";
import { checkStealthSet } from "../lib/txcheck.ts";
import { unsignedTx } from "../lib/actions.ts";
import { b64 } from "../lib/keystore.ts";
import { explorer, short, sol } from "../lib/format.ts";
import { go } from "../lib/router.ts";
import { Callout, PageHead, Panel, Tray } from "../ui/kit.tsx";

const ago = (iso: string | null) => {
  if (!iso) return "not used yet";
  const m = Math.round((Date.now() - new Date(iso).getTime()) / 60_000);
  return m < 1 ? "just now" : m < 60 ? `${m} min ago` : m < 1440 ? `${Math.round(m / 60)} h ago` : `${Math.round(m / 1440)} d ago`;
};

export default function Stealth() {
  const w = useWallet();
  const vault = w.vault?.address;
  const [st, setSt] = useState<StealthStatus | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState<"toggle" | "gather" | null>(null);
  const load = useCallback(async () => {
    if (!vault) return;
    try { setSt(await api.stealth.status(vault)); setErr(null); } catch (e) { setErr(errorText(e)); }
  }, [vault]);
  useEffect(() => { void load(); const t = setInterval(() => void load(), 30_000); return () => clearInterval(t); }, [load]);

  const pro = st ? st.allowed : !!w.me.tier.tier.features.stealth;
  const inSubs = st ? st.subWallets.reduce((a, s) => a + BigInt(s.lamports), 0n) : 0n;
  const toggle = async (on: boolean) => {
    if (!vault) return;
    if (!w.guardian) { setErr("Your Privy wallet is not connected yet. Wait a moment or log in again."); return; }
    setBusy("toggle"); setErr(null);
    try {
      const { tx } = await api.stealth.toggle(vault, on);
      const bytes = checkStealthSet(tx.message, { relayer: w.cfg.relayer, guardian: w.guardian.address, programId: w.cfg.programId, vault, on });
      const signed = await w.guardian.signTransaction(unsignedTx(bytes));
      const r = await api.submit(tx.id, { signedTx: b64(signed) });
      toast.success(on ? "Stealth is on." : "Stealth is off. Everything is moving back to your main address.", {
        description: on ? "Your SOL is spread over new addresses over the next minutes." : undefined,
        actions: [{ label: "View transaction", onClick: () => window.open(explorer(w.cfg.network, "tx", r.signature), "_blank", "noopener") }],
      });
      await load();
      void w.reloadBalances().catch(() => {});
    } catch (e) { setErr(errorText(e)); } finally { setBusy(null); }
  };
  const gather = async () => {
    if (!vault) return;
    setBusy("gather"); setErr(null);
    try {
      const r = await api.stealth.gather(vault);
      toast.success(r.signatures.length ? "Moved back to your main address." : "Nothing to move.");
      await load();
      void w.reloadBalances().catch(() => {});
    } catch (e) { setErr(errorText(e)); } finally { setBusy(null); }
  };

  return (
    <div className="screen-in">
      <PageHead title="Stealth" sub="Trade without copy-trade bots following your wallet." />
      <Panel>
        <div className="grid gap-4 lg:grid-cols-2">
          <Tray>
            <div className="rounded-[22px] bg-app-tile p-6">
              <div className="flex items-center gap-4">
                <span className="grid size-14 shrink-0 place-items-center rounded-full bg-app-tray text-foreground-icon-primary"><RiSpyLine className="size-7" /></span>
                <div className="min-w-0 flex-1">
                  <p className="text-title-2-medium text-text-primary">{!st ? "Stealth" : st.on ? "Stealth on" : "Stealth off"}</p>
                  <p className="text-body-regular text-text-secondary">{st?.on ? "Each trade goes out from a different address." : "All trades go out from your main address."}</p>
                </div>
                {st ? (
                  <Switch size="lg" isSelected={st.on} isDisabled={!!busy || (!st.on && !pro)} onChange={(v) => void toggle(v)} aria-label="Stealth" />
                ) : <Skeleton className="h-8 w-14 rounded-full" />}
              </div>
              {busy === "toggle" && <p className="mt-3 text-caption-1-regular text-text-secondary">Confirm in your Privy wallet…</p>}
              {!pro && (
                <div className="mt-5 flex flex-wrap items-center gap-3 rounded-2xl bg-accent-50 p-4">
                  <RiStarSmileLine className="size-5 text-accent-700" /><span className="flex-1 text-body-regular text-accent-800">Stealth is part of Pro.</span>
                  <Button size="small" onClick={() => go("/tier")}>How to get Pro</Button>
                </div>
              )}
              {err && <Callout tone="error" className="mt-4">{err}</Callout>}
              {st && (st.on || st.subWallets.length > 0) && (
                <div className="mt-5">
                  <div className="flex items-center justify-between gap-3">
                    <p className="text-headline-medium text-text-primary">Your addresses</p>
                    <Button size="small" variant="secondary" iconLeading={RiArrowGoBackLine} disabled={!!busy || st.subWallets.length === 0} onClick={() => void gather()}>{busy === "gather" ? "Moving…" : "Move all back"}</Button>
                  </div>
                  <p className="mt-1 text-caption-1-regular text-text-secondary">
                    Main: {sol(st.vaultFreeLamports)} SOL · Stealth addresses: {sol(inSubs.toString())} SOL. It all counts as one balance, and withdrawals gather it automatically.
                  </p>
                  <ul className="mt-3 flex flex-col gap-2">
                    {st.subWallets.map((s) => (
                      <li key={s.address} className="flex items-center gap-3 rounded-2xl bg-app-tray p-3">
                        <span className="mono min-w-0 flex-1 truncate text-body-medium text-text-primary">{short(s.address, 5)}</span>
                        <span className="shrink-0 text-caption-1-regular text-text-secondary">{sol(s.lamports)} SOL{s.tokens ? ` · ${s.tokens} token${s.tokens > 1 ? "s" : ""}` : ""} · {ago(s.lastTradeAt)}</span>
                        <a className="shrink-0 text-foreground-icon-secondary hover:text-text-primary" href={explorer(w.cfg.network, "account", s.address)} target="_blank" rel="noopener noreferrer" aria-label="Open in explorer"><RiExternalLinkLine className="size-4" /></a>
                      </li>
                    ))}
                    {st.subWallets.length === 0 && <li className="rounded-2xl bg-app-tray p-3 text-body-regular text-text-secondary">The first addresses get funded within a few minutes, or right before your next buy.</li>}
                  </ul>
                </div>
              )}
            </div>
          </Tray>
          <Tray>
            <div className="rounded-[22px] bg-app-tile p-6">
              <p className="text-headline-medium text-text-primary">What it does, honestly</p>
              <ul className="mt-3 flex flex-col gap-2.5 text-body-regular text-text-secondary">
                <li>Your SOL is spread over up to four extra addresses at random moments, and each buy goes out from the least recently used one. Copy-trade bots that follow your main address don’t see these trades.</li>
                <li>It is not anonymity. Every address belongs to the same Enshrinc program and records which wallet it belongs to, and the funding transactions name both. Anyone who looks can link them.</li>
                <li>If no address holds enough for a buy, one is funded right before it. That pair of transactions is easy to connect.</li>
                <li>Nothing changes about safety: money can only go back to your main address or out with your SHRINCS signature. Pausing the platform never blocks a withdrawal.</li>
                <li>You still see one balance and one history.</li>
              </ul>
            </div>
          </Tray>
        </div>
      </Panel>
    </div>
  );
}
