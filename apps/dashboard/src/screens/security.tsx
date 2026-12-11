/* Security (spec 5.10): protection scheme, wallet facts, key on this device,
   remove key, new device. */
import { useState } from 'react'
import {
  RiArrowRightLine, RiComputerLine, RiDeleteBin6Line, RiExternalLinkLine, RiKey2Line, RiLock2Line, RiLockUnlockLine, RiShieldCheckLine,
  RiSmartphoneLine, RiUserLine, RiSafe2Line, RiFlashlightLine,
} from '@remixicon/react'
import { cx } from '@/utils/cx'
import { Button } from '@/components/base/buttons/button'
import { Modal, ModalBody, ModalFooter, ModalHeader } from '@/components/base/modal/modal'
import { Meter } from '@/components/base/meter/meter'
import { toast } from '@/components/base/toast/toast'
import { WALLET, useStore } from '@/src/lib/store'
import { short } from '@/src/lib/format'
import { useFlows } from '@/src/flows/flows'
import { CopyText, Mark, Row, Shield, Tray } from '@/src/ui/kit'
import { PageHead } from './trade'

const NODES = [
  { icon: RiKey2Line, title: 'SHRINCS key', text: 'Made from 24 words in this browser. Signs withdrawals and key changes.', tone: 'bg-accent-500 text-white', can: 'Withdraw, create and revoke keys' },
  { icon: RiSafe2Line, title: 'Vault', text: 'An on-chain program account. Holds your SOL and tokens.', tone: 'bg-app-ink text-app-panel', can: 'Only moves funds for a valid SHRINCS signature' },
  { icon: RiFlashlightLine, title: 'Session keys', text: 'Fast keys with on-chain limits. Trade inside the vault.', tone: 'bg-accent-100 text-accent-700', can: 'Trade within limits. Never withdraw' },
  { icon: RiUserLine, title: 'Guardian (Privy)', text: 'Your login wallet. An emergency brake, nothing more.', tone: 'bg-app-tray text-foreground-icon-primary', can: 'Revoke session keys. Never move funds' },
]

function Scheme() {
  return (
    <Tray>
      <h2 className="text-[22px] leading-7 text-text-primary">How your wallet is protected</h2>
      <p className="mt-1 text-body-regular text-text-secondary">Four parts, each with the smallest power it needs. The program enforces every line below.</p>
      <div className="mt-5 grid gap-3 md:grid-cols-4">
        {NODES.map((n, i) => (
          <div key={n.title} className="relative flex flex-col gap-3 rounded-[22px] bg-app-tile p-5" style={{ animationDelay: `${i * 80}ms` }}>
            <span className={cx('grid size-12 place-items-center rounded-full', n.tone)}><n.icon className="size-6" /></span>
            <p className="text-title-3-medium text-text-primary">{n.title}</p>
            <p className="text-body-regular text-text-secondary">{n.text}</p>
            <p className="mt-auto rounded-xl bg-app-tray px-3 py-2 text-caption-1-medium text-text-primary">{n.can}</p>
            {i < NODES.length - 1 && <span className="absolute -right-[18px] top-9 z-10 hidden size-8 place-items-center rounded-full border border-app-line bg-app-panel text-foreground-icon-tertiary md:grid"><RiArrowRightLine className="size-4" /></span>}
          </div>
        ))}
      </div>
    </Tray>
  )
}

export default function Security() {
  const { demo, set } = useStore()
  const flows = useFlows()
  const [confirm, setConfirm] = useState(false)
  const status = demo.viewOnly ? 'Not on this device' : demo.locked ? 'Locked' : 'Unlocked'
  return (
    <div className="screen-in">
      <PageHead title="Security" sub="Who can move your money, and how this device holds your key." right={<Shield className="self-start lg:self-end" />} />
      <div className="flex flex-col gap-4 rounded-t-[36px] bg-app-panel px-3 pb-6 pt-3 sm:px-4 sm:pt-4 lg:rounded-[36px]">
        <Scheme />
        <div className="grid gap-4 lg:grid-cols-2">
          <Tray>
            <h2 className="mb-4 text-[22px] leading-7 text-text-primary">This wallet</h2>
            <div className="rounded-[22px] bg-app-tile px-5 py-2">
              <div className="divide-y divide-app-line">
                <Row k="Address" v={<CopyText value={WALLET.address} label={<span className="font-mono">{short(WALLET.address, 6)}</span>} />} />
                <Row k="SHRINCS public key" v={<span className="font-mono">{WALLET.shrincsPub}</span>} />
                <Row k="Program" v={<a className="inline-flex items-center gap-1 font-mono text-accent-600" href={`https://verify.osec.io/status/${WALLET.program}`} target="_blank" rel="noreferrer">{short(WALLET.program, 4)} · verified build<RiExternalLinkLine className="size-3.5" /></a>} />
                <Row k="Guardian (Privy)" v={<span className="font-mono">{WALLET.guardian}</span>} />
                <Row k="Solscan" v={<a className="inline-flex items-center gap-1 text-accent-600" href={`https://solscan.io/account/${WALLET.address}`} target="_blank" rel="noreferrer">Open<RiExternalLinkLine className="size-3.5" /></a>} />
              </div>
            </div>
            <div className="mt-3 rounded-[22px] bg-app-tile p-5">
              <div className="mb-1.5 flex justify-between text-body-regular"><span className="text-text-secondary">Fast signatures used</span><span className="num text-text-primary">{WALLET.leavesUsed} / 4,096</span></div>
              <Meter aria-label="Fast signatures used" value={(WALLET.leavesUsed / 4096) * 100} />
              <p className="mt-2 text-caption-1-regular text-text-tertiary">After 4,096 fast signatures the wallet switches to the larger stateless signature, which works forever.</p>
            </div>
          </Tray>
          <div className="flex flex-col gap-4">
            <Tray>
              <h2 className="mb-4 text-[22px] leading-7 text-text-primary">Key on this device</h2>
              <div className="flex flex-wrap items-center gap-4 rounded-[22px] bg-app-tile p-5">
                <span className={cx('grid size-14 place-items-center rounded-full', demo.viewOnly ? 'bg-warn-soft text-warn' : demo.locked ? 'bg-accent-100 text-accent-700' : 'bg-up-soft text-up')}>
                  {demo.locked || demo.viewOnly ? <RiLock2Line className="size-7" /> : <RiLockUnlockLine className="size-7" />}
                </span>
                <div className="min-w-0 flex-1">
                  <p className="text-title-3-medium text-text-primary">{status}</p>
                  <p className="text-body-regular text-text-secondary">The key locks itself after 15 minutes without signing.</p>
                </div>
                {!demo.viewOnly && (demo.locked
                  ? <Button className="h-11 rounded-full px-5" leadingIcon={RiLockUnlockLine} onClick={() => flows.unlock(() => toast.success('Unlocked'))}>Unlock</Button>
                  : <Button variant="secondary" className="h-11 rounded-full px-5" leadingIcon={RiLock2Line} onClick={() => { set({ locked: true }); toast.info('Key locked') }}>Lock now</Button>)}
              </div>
              {!demo.viewOnly && (
                <button onClick={() => setConfirm(true)} className="mt-3 flex w-full items-center gap-3 rounded-[22px] bg-app-tile p-5 text-left transition-colors duration-150 hover:bg-down-soft">
                  <RiDeleteBin6Line className="size-5 text-down" />
                  <span className="flex-1"><span className="block text-body-medium text-down">Remove key from this device</span><span className="block text-caption-1-regular text-text-secondary">The device switches to View only. Your funds stay in the vault.</span></span>
                </button>
              )}
            </Tray>
            <Tray>
              <h2 className="mb-4 text-[22px] leading-7 text-text-primary">New device</h2>
              <ol className="flex flex-col gap-2">
                {[
                  { I: RiSmartphoneLine, t: 'Log in with the same Privy account', d: 'Your vault and history appear in View only.' },
                  { I: RiKey2Line, t: 'Choose “Restore with 24 words”', d: 'Paste or type your words. The key is rebuilt in that browser.' },
                  { I: RiComputerLine, t: 'Set a device password', d: 'It encrypts the key on that device only.' },
                ].map((s, i) => (
                  <li key={s.t} className="flex items-start gap-3 rounded-[20px] bg-app-tile p-4">
                    <span className="grid size-8 shrink-0 place-items-center rounded-full bg-app-tray text-caption-1-semibold text-text-primary">{i + 1}</span>
                    <span><span className="block text-body-medium text-text-primary">{s.t}</span><span className="block text-body-regular text-text-secondary">{s.d}</span></span>
                    <s.I className="ml-auto size-5 text-foreground-icon-tertiary" />
                  </li>
                ))}
              </ol>
            </Tray>
          </div>
        </div>
      </div>
      <Modal isOpen={confirm} onOpenChange={setConfirm} size="sm" role="alertdialog">
        <ModalHeader title="Remove key from this device?" description="You’ll need your 24 words to sign anything here again. Without them, nobody can withdraw, including Enshrinc." icon={RiDeleteBin6Line} tone="danger" />
        <ModalBody><div className="flex items-center gap-3 rounded-2xl bg-app-tray p-3 text-body-regular text-text-secondary"><Mark className="size-5 text-accent-500" />Your vault and balance stay exactly as they are.</div></ModalBody>
        <ModalFooter><Button variant="secondary" onClick={() => setConfirm(false)}>Cancel</Button><Button variant="danger" onClick={() => { setConfirm(false); set({ viewOnly: true }); toast.info('Key removed', { description: 'This device is now View only.' }) }}>Remove key</Button></ModalFooter>
      </Modal>
    </div>
  )
}

export { RiShieldCheckLine }
