/* Stealth (hidden update, shown only when switched on): honest description, Pro only. The switch is
   off until the update ships. */
import { RiSpyLine, RiStarSmileLine } from "@remixicon/react";
import { Switch } from "@/components/base/switch/switch";
import { Button } from "@/components/base/buttons/button";
import { useWallet } from "../lib/wallet.tsx";
import { go } from "../lib/router.ts";
import { PageHead, Panel, Tray } from "../ui/kit.tsx";

export default function Stealth() {
  const w = useWallet();
  const pro = !!w.me.tier.tier.features.stealth;
  return (
    <div className="screen-in">
      <PageHead title="Stealth" sub="Trade without copy-trade bots following your wallet."
        right={<span className="rounded-full bg-accent-100 px-3 py-1 text-caption-1-semibold text-accent-700">Upcoming update · preview</span>} />
      <Panel>
        <div className="grid gap-4 lg:grid-cols-2">
          <Tray>
            <div className="rounded-[22px] bg-app-tile p-6">
              <div className="flex items-center gap-4">
                <span className="grid size-14 place-items-center rounded-full bg-app-tray text-foreground-icon-primary"><RiSpyLine className="size-7" /></span>
                <div className="flex-1"><p className="text-title-2-medium text-text-primary">Stealth off</p><p className="text-body-regular text-text-secondary">Switches on when the update ships.</p></div>
                <Switch size="lg" isSelected={false} isDisabled aria-label="Stealth (not available yet)" />
              </div>
              {!pro && (
                <div className="mt-5 flex flex-wrap items-center gap-3 rounded-2xl bg-accent-50 p-4">
                  <RiStarSmileLine className="size-5 text-accent-700" /><span className="flex-1 text-body-regular text-accent-800">Stealth is part of Pro.</span>
                  <Button size="small" onClick={() => go("/tier")}>How to get Pro</Button>
                </div>
              )}
            </div>
          </Tray>
          <Tray>
            <div className="rounded-[22px] bg-app-tile p-6">
              <p className="text-headline-medium text-text-primary">What it does, honestly</p>
              <ul className="mt-3 flex flex-col gap-2.5 text-body-regular text-text-secondary">
                <li>Each trade goes out from a new sub-address, so copy-trade bots can’t simply follow your main wallet.</li>
                <li>An analyst who studies the program and where the sub-addresses are funded from can still link them. This is not full anonymity.</li>
                <li>You still see one balance and one history.</li>
              </ul>
            </div>
          </Tray>
        </div>
      </Panel>
    </div>
  );
}
