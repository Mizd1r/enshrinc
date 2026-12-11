/* Security: protection scheme, wallet facts, key on this device (lock / unlock / remove), new device. */
import { useState } from "react";
import { RiArrowRightLine, RiComputerLine, RiDeleteBin6Line, RiExternalLinkLine, RiKey2Line, RiLock2Line, RiLockUnlockLine, RiSmartphoneLine, RiUserLine, RiSafe2Line, RiFlashlightLine } from "@remixicon/react";
import { cx } from "@/utils/cx";
import { Button } from "@/components/base/buttons/button";
import { Modal, ModalBody, ModalFooter, ModalHeader } from "@/components/base/modal/modal";
import { Meter } from "@/components/base/meter/meter";
import { toast } from "@/components/base/toast/toast";
import { useWallet } from "../lib/wallet.tsx";
import { signer } from "../lib/signer.ts";
import { store } from "../lib/store.ts";
import { explorer, short } from "../lib/format.ts";
import { verifyUrl } from "../lib/router.ts";
import { CopyText, H2, Mark, PageHead, Panel, Row, Shield, Tray } from "../ui/kit.tsx";

const NODES = [
  { icon: RiKey2Line, title: "SHRINCS key", text: "Made from 24 words in this browser. Signs withdrawals and key changes.", tone: "bg-accent-500 text-white", can: "Withdraw, create and revoke keys" },
  { icon: RiSafe2Line, title: "Wallet", text: "An on-chain program account. Holds your SOL and tokens.", tone: "bg-app-ink text-app-panel", can: "Only moves funds for a valid SHRINCS signature" },
  { icon: RiFlashlightLine, title: "Session keys", text: "Fast keys with on-chain limits. Trade inside the wallet.", tone: "bg-accent-100 text-accent-700", can: "Trade within limits. Never withdraw" },
  { icon: RiUserLine, title: "Guardian (Privy)", text: "Your login wallet. An emergency brake, nothing more.", tone: "bg-app-tray text-foreground-icon-primary", can: "Revoke session keys. Never move funds" },
];

function Scheme() {
  return (
    <Tray>
      <H2>How your wallet is protected</H2>
      <p className="mt-1 text-body-regular text-text-secondary">Four parts, each with the smallest power it needs. The program enforces every line below; the Enshrinc server and relayer can’t move your funds, even if they are compromised.</p>
      <div className="mt-5 grid gap-3 md:grid-cols-4">
        {NODES.map((n, i) => (
          <div key={n.title} className="relative flex flex-col gap-3 rounded-[22px] bg-app-tile p-5">
            <span className={cx("grid size-12 place-items-center rounded-full", n.tone)}><n.icon className="size-6" /></span>
            <p className="text-title-3-medium text-text-primary">{n.title}</p>
            <p className="text-body-regular text-text-secondary">{n.text}</p>
            <p className="mt-auto rounded-xl bg-app-tray px-3 py-2 text-caption-1-medium text-text-primary">{n.can}</p>
            {i < NODES.length - 1 && <span aria-hidden className="absolute -right-[18px] top-9 z-10 hidden size-8 place-items-center rounded-full border border-app-line bg-app-panel text-foreground-icon-tertiary md:grid"><RiArrowRightLine className="size-4" /></span>}
          </div>
        ))}
      </div>
    </Tray>
  );
}

export default function Security() {
  const w = useWallet();
  const v = w.vault!;
  const [confirm, setConfirm] = useState(false);
  const b = w.balances?.vault;
  const total = b ? 2 ** b.depth : null;
  const used = b && total !== null ? total - b.statefulLeft : null;
  const status = !w.key ? "Not on this device" : w.unlocked ? "Unlocked" : "Locked";
  const remove = async () => {
    await signer.lock(); await store.deleteKey(w.key!.pubkey);
    setConfirm(false);
    toast.info("Key removed", { description: "This device is now View only." });
    location.assign("/");
  };
  return (
    <div className="screen-in">
      <PageHead title="Security" sub="Who can move your money, and how this device holds your key." right={<Shield className="self-start lg:self-end" />} />
      <Panel className="flex flex-col gap-4">
        <Scheme />
        <div className="grid gap-4 lg:grid-cols-2">
          <Tray>
            <H2 className="mb-4">This wallet</H2>
            <div className="rounded-[22px] bg-app-tile px-5 py-2">
              <div className="divide-y divide-app-line">
                <Row k="Address" v={<CopyText value={v.address} label={<span className="mono">{short(v.address, 6)}</span>} />} />
                <Row k="SHRINCS public key" v={<CopyText value={v.pubkey} what="Public key" label={<span className="mono">{v.pubkey.slice(0, 8)}…{v.pubkey.slice(-6)}</span>} />} />
                <Row k="Program" v={<a className="inline-flex items-center gap-1 mono text-accent-600" href={verifyUrl(w.cfg.programId)} target="_blank" rel="noopener noreferrer">{short(w.cfg.programId, 4)} · verified build<RiExternalLinkLine className="size-3.5" /></a>} />
                <Row k="Guardian (Privy)" v={<CopyText value={v.guardian} what="Guardian address" label={<span className="mono">{short(v.guardian, 4)}</span>} />} />
                <Row k="Solscan" v={<a className="inline-flex items-center gap-1 text-accent-600" href={explorer(w.cfg.network, "account", v.address)} target="_blank" rel="noopener noreferrer">Open<RiExternalLinkLine className="size-3.5" /></a>} />
              </div>
            </div>
            <div className="mt-3 rounded-[22px] bg-app-tile p-5">
              <div className="mb-1.5 flex justify-between text-body-regular"><span className="text-text-secondary">Fast signatures used</span><span className="num text-text-primary">{used !== null && total !== null ? `${used.toLocaleString()} / ${total.toLocaleString()}` : "…"}</span></div>
              <Meter aria-label="Fast signatures used" value={used !== null && total ? (used / total) * 100 : 0} />
              <p className="mt-2 text-caption-1-regular text-text-tertiary">After {total !== null ? total.toLocaleString() : "all"} fast signatures the wallet switches to the larger stateless signature, which works forever.</p>
            </div>
          </Tray>
          <div className="flex flex-col gap-4">
            <Tray>
              <H2 className="mb-4">Key on this device</H2>
              <div className="flex flex-wrap items-center gap-4 rounded-[22px] bg-app-tile p-5">
                <span className={cx("grid size-14 place-items-center rounded-full", !w.key ? "bg-warn-soft text-warn" : w.unlocked ? "bg-up-soft text-up" : "bg-accent-100 text-accent-700")}>
                  {w.unlocked ? <RiLockUnlockLine className="size-7" /> : <RiLock2Line className="size-7" />}
                </span>
                <div className="min-w-0 flex-1">
                  <p data-testid="key-status" className="text-title-3-medium text-text-primary">{status}</p>
                  <p className="text-body-regular text-text-secondary">{w.key ? "Encrypted with your password (Argon2id + AES-GCM). It locks itself after 15 minutes without signing." : "Restore with your 24 words to sign here."}</p>
                </div>
                {w.key && (w.unlocked
                  ? <Button variant="secondary" className="h-11 rounded-full px-5" leadingIcon={RiLock2Line} onClick={() => { void signer.lock(); toast.info("Key locked"); }}>Lock now</Button>
                  : <Button className="h-11 rounded-full px-5" leadingIcon={RiLockUnlockLine} onClick={() => void w.unlock().then((ok) => ok && toast.success("Unlocked"))}>Unlock</Button>)}
              </div>
              {w.key && (
                <button type="button" onClick={() => setConfirm(true)} className="mt-3 flex w-full items-center gap-3 rounded-[22px] bg-app-tile p-5 text-left transition-colors duration-150 hover:bg-down-soft">
                  <RiDeleteBin6Line className="size-5 text-down" />
                  <span className="flex-1"><span className="block text-body-medium text-down">Remove key from this device</span><span className="block text-caption-1-regular text-text-secondary">The device switches to View only. Your funds stay in the wallet.</span></span>
                </button>
              )}
            </Tray>
            <Tray>
              <H2 className="mb-4">New device</H2>
              <ol className="flex flex-col gap-2">
                {[
                  { I: RiSmartphoneLine, t: "Log in with the same Privy account", d: "Your wallet and history appear in View only." },
                  { I: RiKey2Line, t: "Choose “Restore with 24 words”", d: "Paste or type your words. The key is rebuilt in that browser." },
                  { I: RiComputerLine, t: "Set a device password", d: "It encrypts the key on that device only." },
                ].map((s, i) => (
                  <li key={s.t} className="flex items-start gap-3 rounded-[20px] bg-app-tile p-4">
                    <span className="grid size-8 shrink-0 place-items-center rounded-full bg-app-tray text-caption-1-semibold text-text-primary">{i + 1}</span>
                    <span><span className="block text-body-medium text-text-primary">{s.t}</span><span className="block text-body-regular text-text-secondary">{s.d}</span></span>
                    <s.I className="ml-auto size-5 shrink-0 text-foreground-icon-tertiary" />
                  </li>
                ))}
              </ol>
              <p className="mt-3 text-caption-1-regular text-text-tertiary">Without the 24 words nobody can withdraw, including Enshrinc.</p>
            </Tray>
          </div>
        </div>
      </Panel>
      <Modal isOpen={confirm} onOpenChange={setConfirm} size="sm" role="alertdialog">
        <ModalHeader title="Remove key from this device?" description="You’ll need your 24 words to sign anything here again. Without them, nobody can withdraw, including Enshrinc." icon={RiDeleteBin6Line} tone="danger" />
        <ModalBody><div className="flex items-center gap-3 rounded-2xl bg-app-tray p-3 text-body-regular text-text-secondary"><Mark className="size-5 text-accent-500" />Your wallet and balance stay exactly as they are.</div></ModalBody>
        <ModalFooter><Button variant="secondary" onClick={() => setConfirm(false)}>Cancel</Button><Button variant="danger" onClick={() => void remove()}>Remove key</Button></ModalFooter>
      </Modal>
    </div>
  );
}
