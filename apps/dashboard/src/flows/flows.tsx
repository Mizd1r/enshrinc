/* Modal flows shared by every screen: Receive, Send / Withdraw, Unlock and
   the SHRINCS signing stepper (spec 5.4, 5.5, 5.11). */
import { createContext, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import QRCode from 'qrcode'
import {
  RiArrowRightUpLine, RiCheckLine, RiErrorWarningLine, RiExternalLinkLine, RiLock2Line, RiLockUnlockLine, RiQrCodeLine, RiRefreshLine, RiSendPlaneLine, RiShieldCheckLine,
} from '@remixicon/react'
import { cx } from '@/utils/cx'
import { Modal, ModalBody, ModalFooter, ModalHeader } from '@/components/base/modal/modal'
import { Button } from '@/components/base/buttons/button'
import { Input } from '@/components/base/input/input'
import { Select, SelectItem } from '@/components/base/select/select'
import { toast } from '@/components/base/toast/toast'
import { TOKENS, WALLET, useStore } from '@/src/lib/store'
import { num, short, usd } from '@/src/lib/format'
import { CopyText, Row, Shield, TokenIcon } from '@/src/ui/kit'

type SignJob = { title: string; summary: { k: string; v: ReactNode }[]; chunks: number; done: string; onDone?: () => void }
type Ctx = { receive: () => void; send: (sym?: string) => void; sign: (job: SignJob) => void; unlock: (then?: () => void) => void }
const C = createContext<Ctx>(null!)
export const useFlows = () => useContext(C)

export function FlowsProvider({ children }: { children: ReactNode }) {
  const [receive, setReceive] = useState(false)
  const [send, setSend] = useState<string | null>(null)
  const [job, setJob] = useState<SignJob | null>(null)
  const [unlockThen, setUnlockThen] = useState<(() => void) | null | undefined>(undefined)
  const { demo } = useStore()

  const api = useMemo<Ctx>(() => ({
    receive: () => setReceive(true),
    send: sym => {
      if (demo.viewOnly) { toast.info('View only', { description: 'This device does not have your SHRINCS key. Restore with 24 words to send.' }); return }
      setSend(sym ?? 'SOL')
    },
    sign: j => {
      if (demo.viewOnly) { toast.info('View only', { description: 'Signing needs the SHRINCS key on this device.' }); return }
      if (demo.locked) setUnlockThen(() => () => setJob(j))
      else setJob(j)
    },
    unlock: then => setUnlockThen(() => then ?? null),
  }), [demo.viewOnly, demo.locked])

  return (
    <C.Provider value={api}>
      {children}
      <ReceiveModal open={receive} onClose={() => setReceive(false)} />
      <SendModal sym={send} onClose={() => setSend(null)} onSign={j => { setSend(null); api.sign(j) }} />
      <UnlockModal open={unlockThen !== undefined} onClose={() => setUnlockThen(undefined)} onUnlocked={() => { const t = unlockThen; setUnlockThen(undefined); t?.() }} />
      <SignModal job={job} onClose={() => setJob(null)} />
    </C.Provider>
  )
}

/* ── Receive ──────────────────────────────────────────────────────────── */

function Qr({ value, className }: { value: string; className?: string }) {
  const [svg, setSvg] = useState('')
  useEffect(() => { QRCode.toString(value, { type: 'svg', margin: 0, color: { dark: '#0a0a0a', light: '#ffffff' } }).then(setSvg) }, [value])
  return <div className={cx('rounded-2xl bg-white p-4 [&_svg]:h-full [&_svg]:w-full', className)} dangerouslySetInnerHTML={{ __html: svg }} />
}

function ReceiveModal({ open, onClose }: { open: boolean; onClose: () => void }) {
  return (
    <Modal isOpen={open} onOpenChange={o => !o && onClose()} size="sm">
      <ModalHeader title="Receive" description="Send SOL or any SPL token to this address, from any wallet or exchange." icon={RiQrCodeLine} />
      <ModalBody>
        <div className="flex flex-col items-center gap-4">
          <div className="relative">
            <Qr value={WALLET.address} className="size-56 border border-border-button-default" />
          </div>
          <Shield />
          <div className="w-full rounded-2xl bg-app-tray p-3">
            <p className="text-caption-1-regular text-text-tertiary">Your Enshrinc wallet</p>
            <p className="num mt-1 break-all font-mono text-body-2-regular text-text-primary">{WALLET.address}</p>
          </div>
          <p className="text-caption-1-regular text-text-tertiary">Use the Solana network. Deposits show up here in a few seconds.</p>
        </div>
      </ModalBody>
      <ModalFooter>
        <Button variant="secondary" leadingIcon={RiExternalLinkLine} onClick={() => window.open(`https://solscan.io/account/${WALLET.address}`, '_blank')}>Solscan</Button>
        <Button onClick={() => { navigator.clipboard?.writeText(WALLET.address).catch(() => {}); toast.success('Address copied') }}>Copy address</Button>
      </ModalFooter>
    </Modal>
  )
}

/* ── Send / Withdraw ─────────────────────────────────────────────────── */

function SendModal({ sym, onClose, onSign }: { sym: string | null; onClose: () => void; onSign: (j: SignJob) => void }) {
  const [token, setToken] = useState('SOL')
  const [amount, setAmount] = useState('')
  const [to, setTo] = useState('')
  const [step, setStep] = useState<'form' | 'review'>('form')
  useEffect(() => { if (sym) { setToken(sym); setAmount(''); setTo(''); setStep('form') } }, [sym])
  const t = TOKENS.find(x => x.sym === token)!
  const a = parseFloat(amount) || 0
  const tooMuch = a > t.amount
  const badAddr = to.length > 0 && !/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(to)
  const ok = a > 0 && !tooMuch && to.length > 0 && !badAddr

  return (
    <Modal isOpen={!!sym} onOpenChange={o => !o && onClose()} size="md">
      <ModalHeader title={step === 'form' ? 'Send / Withdraw' : 'Review & sign'} description={step === 'form' ? 'Move funds out of your vault. Only your SHRINCS key can sign this.' : 'Check what, how much and where. This can’t be undone.'} icon={RiSendPlaneLine} />
      <ModalBody>
        {step === 'form' ? (
          <div className="flex flex-col gap-4">
            <Select label="Token" selectedKey={token} onSelectionChange={k => setToken(String(k))} triggerClassName="w-full" popoverClassName="w-(--trigger-width)" className="gap-1.5">
              {TOKENS.map(x => (
                <SelectItem key={x.sym} id={x.sym} textValue={x.sym}>
                  <span className="flex w-full items-center gap-2"><TokenIcon sym={x.sym} size={20} /><span className="text-text-primary">{x.sym}</span><span className="ml-auto num text-text-tertiary">{num(x.amount, 4)}</span></span>
                </SelectItem>
              ))}
            </Select>
            <Input label="Amount" placeholder="0.00" value={amount} onChange={setAmount} inputMode="decimal" isInvalid={tooMuch} errorMessage={`You have ${num(t.amount, 4)} ${token}.`}
              hint={`Available: ${num(t.amount, 4)} ${token} · ${usd(t.amount * t.price)}`}
              trailingAddon={<button className="mr-1 rounded-md bg-accent-100 px-2 py-0.5 text-caption-1-semibold text-accent-700" onClick={() => setAmount(String(t.amount))}>Max</button>} />
            <Input label="Recipient address" placeholder="Solana address" value={to} onChange={setTo} isInvalid={badAddr} errorMessage="This doesn’t look like a Solana address." inputDir="ltr" />
          </div>
        ) : (
          <div className="flex flex-col gap-4">
            <div className="flex items-center gap-3 rounded-2xl bg-app-tray p-4">
              <TokenIcon sym={token} size={44} />
              <div>
                <p className="num text-title-2-medium text-text-primary">{num(a, 6)} {token}</p>
                <p className="num text-body-regular text-text-secondary">≈ {usd(a * t.price)}</p>
              </div>
            </div>
            <div className="divide-y divide-app-line">
              <Row k="To" v={<span className="font-mono">{short(to, 6)}</span>} />
              <Row k="Signed by" v="SHRINCS key · this browser" />
              <Row k="Signature" v="725 B · stateful leaf #18" />
              <Row k="Network fee" v={<span className="text-up">0 for you · paid by Enshrinc</span>} />
            </div>
            <p className="rounded-xl bg-accent-50 p-3 text-caption-1-regular text-accent-800">Signed with your SHRINCS key in this browser. Network fees are paid by Enshrinc.</p>
          </div>
        )}
      </ModalBody>
      <ModalFooter>
        {step === 'form' ? (
          <>
            <Button variant="secondary" onClick={onClose}>Cancel</Button>
            <Button disabled={!ok} onClick={() => setStep('review')} trailingIcon={RiArrowRightUpLine}>Review</Button>
          </>
        ) : (
          <>
            <Button variant="secondary" onClick={() => setStep('form')}>Back</Button>
            <Button leadingIcon={RiShieldCheckLine} onClick={() => onSign({
              title: `Send ${num(a, 6)} ${token}`,
              summary: [{ k: 'To', v: short(to, 6) }, { k: 'Amount', v: `${num(a, 6)} ${token}` }],
              chunks: 1,
              done: `${num(a, 6)} ${token} sent`,
            })}>Sign & send</Button>
          </>
        )}
      </ModalFooter>
    </Modal>
  )
}

/* ── Unlock ──────────────────────────────────────────────────────────── */

function UnlockModal({ open, onClose, onUnlocked }: { open: boolean; onClose: () => void; onUnlocked: () => void }) {
  const [pw, setPw] = useState('')
  const [err, setErr] = useState(false)
  const { set } = useStore()
  useEffect(() => { if (open) { setPw(''); setErr(false) } }, [open])
  const submit = () => {
    if (pw.length < 4) { setErr(true); return }
    set({ locked: false }); onUnlocked()
  }
  return (
    <Modal isOpen={open} onOpenChange={o => !o && onClose()} size="sm">
      <ModalHeader title="Unlock your SHRINCS key" description="Your key is encrypted in this browser. It locks itself after 15 minutes without signing." icon={RiLockUnlockLine} />
      <ModalBody>
        <form id="unlock" onSubmit={e => { e.preventDefault(); submit() }}>
          <Input label="Device password" type="password" value={pw} onChange={v => { setPw(v); setErr(false) }} isInvalid={err} errorMessage="Wrong password. Try again." autoFocus placeholder="••••••••" />
        </form>
        <p className="mt-3 text-caption-1-regular text-text-tertiary">Demo: any password with 4+ characters works.</p>
      </ModalBody>
      <ModalFooter>
        <Button variant="secondary" onClick={onClose}>Cancel</Button>
        <Button type="submit" form="unlock" leadingIcon={RiLock2Line}>Unlock</Button>
      </ModalFooter>
    </Modal>
  )
}

/* ── SHRINCS signing stepper ─────────────────────────────────────────── */

export function SignSteps({ chunks, run, onDone, fail }: { chunks: number; run: boolean; onDone?: () => void; fail?: boolean }) {
  const steps = ['Preparing', 'Reserving leaf on-chain', 'Signing in browser', ...Array.from({ length: chunks }, (_, i) => `Sending ${i + 1}/${chunks}`), 'Confirmed']
  const [i, setI] = useState(0)
  const done = useRef(onDone); done.current = onDone
  useEffect(() => {
    if (!run) return
    setI(0)
    let k = 0
    const t = setInterval(() => {
      k++
      if (fail && k === 3 + chunks - 1) { clearInterval(t); setI(-k); return }
      setI(k)
      if (k >= steps.length - 1) { clearInterval(t); done.current?.() }
    }, 750)
    return () => clearInterval(t)
  }, [run, chunks, fail, steps.length])
  const failedAt = i < 0 ? -i : -1
  const cur = i < 0 ? -i : i
  return (
    <ol className="flex flex-col gap-0.5">
      {steps.map((s, n) => {
        const state = failedAt === n ? 'fail' : n < cur || (n === steps.length - 1 && cur === n) ? 'done' : n === cur ? 'now' : 'todo'
        return (
          <li key={s} className="flex items-center gap-3 py-1.5">
            <span className={cx('grid size-6 shrink-0 place-items-center rounded-full text-caption-2-semibold transition-colors duration-300',
              state === 'done' && 'bg-accent-500 text-white', state === 'now' && 'bg-accent-100 text-accent-700 ring-2 ring-accent-300', state === 'todo' && 'bg-app-tray text-text-tertiary', state === 'fail' && 'bg-down text-white')}>
              {state === 'done' ? <RiCheckLine className="size-4" /> : state === 'fail' ? '!' : n + 1}
            </span>
            <span className={cx('text-body-regular', state === 'todo' ? 'text-text-tertiary' : 'text-text-primary')}>{s}</span>
            {state === 'now' && <span className="ml-auto size-4 animate-spin rounded-full border-2 border-accent-300 border-t-accent-600" />}
          </li>
        )
      })}
    </ol>
  )
}

function SignModal({ job, onClose }: { job: SignJob | null; onClose: () => void }) {
  const [phase, setPhase] = useState<'run' | 'done' | 'fail'>('run')
  const [attempt, setAttempt] = useState(0)
  useEffect(() => { if (job) { setPhase('run'); setAttempt(0) } }, [job])
  const running = phase === 'run'
  return (
    <Modal isOpen={!!job} onOpenChange={o => !o && !running && onClose()} size="sm" isDismissable={!running}>
      {job && (
        <>
          <ModalHeader title={phase === 'done' ? 'Done' : phase === 'fail' ? 'Couldn’t finish' : job.title} description={phase === 'run' ? 'One tap: keep this window open until it’s confirmed.' : undefined} icon={phase === 'fail' ? RiErrorWarningLine : RiShieldCheckLine} tone={phase === 'fail' ? 'danger' : 'default'} showCloseButton={!running} />
          <ModalBody>
            {phase === 'done' ? (
              <div className="screen-in flex flex-col items-center gap-3 py-4 text-center">
                <span className="grid size-14 place-items-center rounded-full bg-up-soft text-up"><RiCheckLine className="size-7" /></span>
                <p className="text-title-3-medium text-text-primary">{job.done}</p>
                <Shield />
              </div>
            ) : (
              <>
                <SignSteps key={attempt} chunks={job.chunks} run fail={attempt === 0 && job.title.includes('FAIL')} onDone={() => { setPhase('done'); job.onDone?.() }} />
                {phase === 'fail' && <p className="mt-3 text-body-regular text-down">The network didn’t confirm chunk 2 in time. Nothing left your vault. Try again.</p>}
              </>
            )}
          </ModalBody>
          <ModalFooter>
            {phase === 'done' && <>
              <Button variant="secondary" leadingIcon={RiExternalLinkLine} onClick={() => window.open('https://solscan.io', '_blank')}>View transaction</Button>
              <Button onClick={onClose}>Close</Button>
            </>}
            {phase === 'fail' && <Button leadingIcon={RiRefreshLine} onClick={() => { setAttempt(a => a + 1); setPhase('run') }}>Try again</Button>}
            {phase === 'run' && <Button variant="secondary" disabled>Signing…</Button>}
          </ModalFooter>
        </>
      )}
    </Modal>
  )
}

export { CopyText }
