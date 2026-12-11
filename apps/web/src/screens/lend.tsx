/* Lend your bag (hidden update, shown only when switched on): what it will be. Nothing here moves
   money yet, so every action is off with the reason next to it. */
import { RiHandCoinLine, RiShieldCheckLine, RiUserStarLine } from "@remixicon/react";
import { Button } from "@/components/base/buttons/button";
import { useWallet } from "../lib/wallet.tsx";
import { go } from "../lib/router.ts";
import { Empty, H2, PageHead, Panel, Row, Tray } from "../ui/kit.tsx";

export default function Lend() {
  const w = useWallet();
  const included = !!w.me.tier.tier.features.lend;
  return (
    <div className="screen-in">
      <PageHead title="Lend your bag" sub="Let a trader trade your money inside your rules. Funds never leave your wallet."
        right={<span className="rounded-full bg-accent-100 px-3 py-1 text-caption-1-semibold text-accent-700">Upcoming update · preview</span>} />
      <Panel>
        {!included && (
          <div className="mb-4 flex flex-wrap items-center gap-3 rounded-2xl bg-accent-50 p-4 text-body-regular text-accent-800">
            <span className="flex-1">Lend your bag is part of the Holder and Pro tiers.</span>
            <Button size="small" onClick={() => go("/tier")}>See tiers</Button>
          </div>
        )}
        <div className="grid gap-4 lg:grid-cols-[1fr_380px]">
          <Tray>
            <H2 className="mb-4">Traders</H2>
            <div className="rounded-[22px] bg-app-tile">
              <Empty icon={RiUserStarLine} title="Traders appear here when Lend opens" text="Each trader will show on-chain PnL, volume and drawdown across every mandate, so you pick on facts." />
            </div>
          </Tray>
          <Tray className="lg:self-start">
            <H2 className="mb-3">How a mandate works</H2>
            <div className="rounded-[22px] bg-app-tile px-4 py-1">
              <Row k="Funds stay in" v="Your wallet" />
              <Row k="Trader can withdraw" v={<span className="text-up">Never</span>} />
              <Row k="Limits" v="Per trade, per day, slippage, term" />
              <Row k="Trader’s share" v="Only from profit above the high-water mark" />
              <Row k="You can close" v="Any time" />
            </div>
            <Button className="mt-4 h-14 w-full rounded-full" leadingIcon={RiHandCoinLine} disabled title="Opens when the update ships">Offer a mandate</Button>
            <p className="mt-2 flex items-center gap-1.5 text-caption-1-regular text-text-tertiary"><RiShieldCheckLine className="size-4" />Opens when the update ships. Nothing to sign yet.</p>
          </Tray>
        </div>
      </Panel>
    </div>
  );
}
