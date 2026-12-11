/* Session keys (spec 5.7): list, tier limit, New key wizard with presets,
   Import key, Quick revoke via the Privy guardian. */
import { useState } from 'react'
import {
  RiAddLine, RiAlarmWarningLine, RiDownload2Line, RiExternalLinkLine, RiEyeLine, RiEyeOffLine, RiFlashlightLine, RiKey2Line,
  RiShieldCheckLine, RiShieldFlashLine, RiTimeLine, RiCloseCircleLine, RiSettings3Line, RiCheckLine,
} from '@remixicon/react'
import { cx } from '@/utils/cx'
import { Button } from '@/components/base/buttons/button'
import { Modal, ModalBody, ModalFooter, ModalHeader } from '@/components/base/modal/modal'
import { Input } from '@/components/base/input/input'
import { Switch } from '@/components/base/switch/switch'
import { Meter } from '@/components/base/meter/meter'
import { Checkbox } from '@/components/base/checkbox/checkbox'
import { Chip } from '@/components/base/badges/chip'
import { toast } from '@/components/base/toast/toast'
import { KEYS, useStore, type Key } from '@/src/lib/store'
import { useFlows } from '@/src/flows/flows'
import { CopyText, Empty, Row, Tray } from '@/src/ui/kit'
import { PageHead } from './trade'

const LIMIT = { Free: 1, Holder: 3, Pro: 10 } as const

function KeyCard({ k, onRevoke }: { k: Key; onRevoke: () => void }) {
  const [shown, setShown] = useState(false)
  const secret = '4vJ9xQm2…' + k.pub.replace('…', '') + 'Zt8LwqPa3sN7'
  const pct = (k.used / k.daily) * 100
  return (
    <Tray className="flex flex-col gap-3">
      <div className="rounded-[22px] bg-app-tile p-5">
        <div className="flex items-start gap-3">
          <span className={cx('grid size-12 shrink-0 place-items-center rounded-full', k.preset === 'Safe' ? 'bg-up-soft text-up' : 'bg-accent-100 text-accent-700')}>
            {k.preset === 'Safe' ? <RiShieldCheckLine className="size-6" /> : <RiFlashlightLine className="size-6" />}
          </span>
          <div className="min-w-0 flex-1">
            <p className="flex items-center gap-2 text-[22px] leading-7 text-text-primary">{k.name} <Chip variant="subtle" color={k.preset === 'Safe' ? 'lime' : 'purple'}>{k.preset}</Chip></p>
            <p className="mt-0.5 flex items-center gap-1.5 text-body-regular text-text-secondary"><RiTimeLine className="size-4" />Expires in {k.expires}</p>
          </div>
          <span className="flex items-center gap-1.5 rounded-full bg-up-soft px-2.5 py-1 text-caption-1-semibold text-up"><span className="size-1.5 rounded-full bg-up" />Active</span>
        </div>
        <div className="mt-5">
          <div className="mb-1.5 flex justify-between text-body-regular"><span className="text-text-secondary">Used today</span><span className="num text-text-primary">{k.used} / {k.daily} SOL</span></div>
          <Meter aria-label="Daily limit used" value={pct} tone={pct > 80 ? 'warning' : 'accent'} variant="dashes" />
        </div>
        <div className="mt-4 divide-y divide-app-line">
          <Row k="Tokens" v={k.tokens} />
          <Row k="Routes" v={<span className="flex justify-end gap-1">{k.routes.map(r => <Chip key={r} variant="subtle" color="neutral">{r}</Chip>)}</span>} />
          <Row k="Per trade" v={`${k.perTrade} SOL`} />
          <Row k="Daily limit" v={`${k.daily} SOL`} />
          <Row k="Max slippage" v={`${k.slippage}%`} />
          <Row k="Public key" v={<CopyText value={k.pub} label={<span className="font-mono">{k.pub}</span>} />} />
        </div>
        <div className="mt-3 rounded-2xl bg-app-tray p-3">
          <div className="flex items-center justify-between">
            <span className="text-caption-1-medium text-text-secondary">Key (base58) · import on another device</span>
            <button onClick={() => setShown(s => !s)} className="inline-flex items-center gap-1 text-caption-1-semibold text-accent-600">{shown ? <RiEyeOffLine className="size-4" /> : <RiEyeLine className="size-4" />}{shown ? 'Hide' : 'Reveal key'}</button>
          </div>
          <p className={cx('mt-1.5 break-all font-mono text-body-2-regular text-text-primary transition-[filter] duration-300', !shown && 'select-none blur-[5px]')}>{secret}</p>
        </div>
      </div>
      <div className="grid grid-cols-3 gap-2">
        <Button variant="secondary" className="h-12 rounded-full" leadingIcon={RiCloseCircleLine} onClick={onRevoke}>Revoke</Button>
        <Button variant="secondary" className="h-12 rounded-full" leadingIcon={RiKey2Line} onClick={() => { navigator.clipboard?.writeText(secret).catch(() => {}); toast.success('Key copied', { description: 'Anyone with this key can trade inside your limits. It can’t withdraw.' }) }}>Copy key</Button>
        <Button variant="secondary" className="h-12 rounded-full" leadingIcon={RiExternalLinkLine} onClick={() => window.open('https://solscan.io', '_blank')}>Tx</Button>
      </div>
    </Tray>
  )
}

/* ── New key wizard ───────────────────────────────────────────────────── */

type Preset = 'Safe' | 'Degen' | 'Custom'
const PRESETS: Record<Preset, { icon: typeof RiKey2Line; title: string; text: string; per: number; daily: number; slip: number; any: boolean; days: number }> = {
  Safe: { icon: RiShieldCheckLine, title: 'Safe', text: 'Only SOL ↔ USDC through Jupiter. A stolen key can’t hurt you.', per: 50, daily: 200, slip: 1, any: false, days: 7 },
  Degen: { icon: RiFlashlightLine, title: 'Degen', text: 'Any pump.fun token, with a hard cap per trade and per day.', per: 2, daily: 10, slip: 15, any: true, days: 1 },
  Custom: { icon: RiSettings3Line, title: 'Custom', text: 'Pick tokens, routes, limits and lifetime yourself.', per: 1, daily: 5, slip: 5, any: false, days: 3 },
}

function NewKeyModal({ open, onClose }: { open: boolean; onClose: () => void }) {
  const flows = useFlows()
  const [step, setStep] = useState(0)
  const [preset, setPreset] = useState<Preset>('Degen')
  const p = PRESETS[preset]
  const [name, setName] = useState('Degen')
  const [any, setAny] = useState(true)
  const [tokens, setTokens] = useState('SOL, USDC')
  const [per, setPer] = useState('2'), [daily, setDaily] = useState('10'), [slip, setSlip] = useState('15'), [days, setDays] = useState('1')
  const [routes, setRoutes] = useState({ Jupiter: true, 'pump.fun': true, PumpSwap: true })
  const choose = (k: Preset) => { const q = PRESETS[k]; setPreset(k); setName(k === 'Custom' ? 'My key' : k); setAny(q.any); setPer(String(q.per)); setDaily(String(q.daily)); setSlip(String(q.slip)); setDays(String(q.days)); setRoutes(k === 'Safe' ? { Jupiter: true, 'pump.fun': false, PumpSwap: false } : { Jupiter: true, 'pump.fun': true, PumpSwap: true }) }
  const reset = () => { setStep(0); choose('Degen') }
  const close = () => { onClose(); setTimeout(reset, 300) }
  const tooMany = !any && tokens.split(',').filter(x => x.trim()).length > 8

  return (
    <Modal isOpen={open} onOpenChange={o => !o && close()} size="lg">
      <ModalHeader title={['New session key', 'Rules', 'Review & sign'][step]} description={['Start from a preset. You can fine-tune everything next.', 'Every rule is stored on-chain and checked on every trade.', 'Creating a key is signed with your SHRINCS key, like a withdrawal.'][step]} icon={RiKey2Line} />
      <ModalBody>
        <div className="mb-5 flex gap-1.5">{[0, 1, 2].map(i => <span key={i} className={cx('h-1 flex-1 rounded-full transition-colors duration-300', i <= step ? 'bg-accent-500' : 'bg-app-tray')} />)}</div>
        {step === 0 && (
          <div role="radiogroup" aria-label="Preset" className="grid gap-3 sm:grid-cols-3">
            {(Object.keys(PRESETS) as Preset[]).map(k => {
              const q = PRESETS[k], on = preset === k
              return (
                <button key={k} role="radio" aria-checked={on} onClick={() => choose(k)}
                  className={cx('flex flex-col gap-3 rounded-3xl border-2 p-4 text-left transition-colors duration-150', on ? 'border-accent-500 bg-accent-50' : 'border-transparent bg-app-tray hover:bg-background-secondary-hover', k === 'Custom' && 'sm:opacity-90')}>
                  <span className="flex items-center justify-between">
                    <span className={cx('grid size-11 place-items-center rounded-full', k === 'Safe' ? 'bg-up-soft text-up' : k === 'Degen' ? 'bg-accent-100 text-accent-700' : 'bg-app-tile text-foreground-icon-primary')}><q.icon className="size-5" /></span>
                    {on && <span className="grid size-6 place-items-center rounded-full bg-accent-500 text-white"><RiCheckLine className="size-4" /></span>}
                  </span>
                  <span className="text-title-3-medium text-text-primary">{q.title}</span>
                  <span className="text-body-regular text-text-secondary">{q.text}</span>
                  <span className="num mt-auto text-caption-1-medium text-text-tertiary">{q.per} SOL / trade · {q.daily} SOL / day</span>
                </button>
              )
            })}
          </div>
        )}
        {step === 1 && (
          <div className="flex flex-col gap-4">
            <Input label="Name" value={name} onChange={setName} />
            <div className="flex items-center justify-between rounded-2xl bg-app-tray p-3">
              <div><p className="text-body-medium text-text-primary">Any token</p><p className="text-caption-1-regular text-text-secondary">Otherwise only the tokens you list (max 8).</p></div>
              <Switch isSelected={any} onChange={setAny} aria-label="Any token" />
            </div>
            {any ? (
              <div className="flex gap-2.5 rounded-2xl bg-warn-soft p-3 text-body-regular text-warn"><RiAlarmWarningLine className="mt-0.5 size-5 shrink-0" />If this key is stolen, the most someone can lose for you is your daily limit: {daily || 0} SOL per day, and it can never withdraw.</div>
            ) : (
              <Input label="Allowed tokens (max 8)" value={tokens} onChange={setTokens} isInvalid={tooMany} errorMessage="Up to 8 tokens per key." hint="Mint addresses or tickers, comma separated." />
            )}
            <div>
              <p className="mb-2 text-body-medium text-text-primary">Routes</p>
              <div className="flex flex-wrap gap-4">{(Object.keys(routes) as (keyof typeof routes)[]).map(r => <Checkbox key={r} isSelected={routes[r]} onChange={v => setRoutes(s => ({ ...s, [r]: v }))}>{r}</Checkbox>)}</div>
            </div>
            <div className="grid grid-cols-2 gap-3">
              <Input label="Per-trade limit (SOL)" value={per} onChange={setPer} inputMode="decimal" />
              <Input label="Daily limit (SOL)" value={daily} onChange={setDaily} inputMode="decimal" />
              <Input label="Max slippage (%)" value={slip} onChange={setSlip} inputMode="decimal" />
              <Input label="Lifetime (days)" value={days} onChange={setDays} inputMode="numeric" />
            </div>
          </div>
        )}
        {step === 2 && (
          <div className="rounded-2xl bg-app-tray px-4 py-1">
            <div className="divide-y divide-app-line">
              <Row k="Name" v={name} /><Row k="Preset" v={preset} />
              <Row k="Tokens" v={any ? 'Any token' : tokens} />
              <Row k="Routes" v={Object.entries(routes).filter(([, v]) => v).map(([k]) => k).join(', ')} />
              <Row k="Per trade" v={`${per} SOL`} /><Row k="Daily limit" v={`${daily} SOL`} />
              <Row k="Max slippage" v={`${slip}%`} /><Row k="Expires" v={`in ${days} day${days === '1' ? '' : 's'}`} />
              <Row k="Can withdraw" v={<span className="text-up">Never</span>} />
            </div>
          </div>
        )}
      </ModalBody>
      <ModalFooter>
        {step > 0 ? <Button variant="secondary" onClick={() => setStep(s => s - 1)}>Back</Button> : <Button variant="secondary" onClick={close}>Cancel</Button>}
        {step < 2 ? <Button disabled={tooMany} onClick={() => setStep(s => s + 1)}>Continue</Button> : (
          <Button leadingIcon={RiShieldCheckLine} onClick={() => { close(); flows.sign({ title: `Create “${name}”`, summary: [], chunks: 2, done: `Key “${name}” is active` }) }}>Review & sign</Button>
        )}
      </ModalFooter>
    </Modal>
  )
}

function ImportModal({ open, onClose }: { open: boolean; onClose: () => void }) {
  const [v, setV] = useState('')
  const bad = v.length > 0 && !/^[1-9A-HJ-NP-Za-km-z]{60,90}$/.test(v)
  return (
    <Modal isOpen={open} onOpenChange={o => !o && onClose()} size="sm">
      <ModalHeader title="Import key" description="Trade from this device with a key you created elsewhere." icon={RiDownload2Line} />
      <ModalBody><Input label="Key (base58)" value={v} onChange={setV} isInvalid={bad} errorMessage="That isn’t a base58 session key." inputDir="ltr" placeholder="Paste key" /></ModalBody>
      <ModalFooter><Button variant="secondary" onClick={onClose}>Cancel</Button><Button disabled={!v || bad} onClick={() => { onClose(); toast.success('Key imported') }}>Import</Button></ModalFooter>
    </Modal>
  )
}

function QuickRevokeModal({ open, onClose }: { open: boolean; onClose: () => void }) {
  const [pick, setPick] = useState(KEYS[0].id)
  return (
    <Modal isOpen={open} onOpenChange={o => !o && onClose()} size="sm">
      <ModalHeader title="Quick revoke (Privy)" description="Emergency stop when your SHRINCS key isn’t at hand. Your Privy guardian can only revoke keys, nothing else." icon={RiShieldFlashLine} tone="danger" />
      <ModalBody>
        <div className="flex flex-col gap-2">
          {KEYS.map(k => (
            <button key={k.id} onClick={() => setPick(k.id)} className={cx('flex items-center justify-between rounded-2xl border-2 p-3 text-left', pick === k.id ? 'border-down bg-down-soft' : 'border-transparent bg-app-tray')}>
              <span className="text-body-medium text-text-primary">{k.name}</span><span className="font-mono text-caption-1-regular text-text-tertiary">{k.pub}</span>
            </button>
          ))}
        </div>
      </ModalBody>
      <ModalFooter><Button variant="secondary" onClick={onClose}>Cancel</Button><Button variant="danger" onClick={() => { onClose(); toast.success('Key revoked by guardian', { description: 'It can’t trade anymore.' }) }}>Sign with Privy & revoke</Button></ModalFooter>
    </Modal>
  )
}

export default function Keys() {
  const { demo, go } = useStore()
  const flows = useFlows()
  const [nk, setNk] = useState(false), [imp, setImp] = useState(false), [qr, setQr] = useState(false)
  const keys = demo.empty ? [] : KEYS
  const limit = LIMIT[demo.tier]
  const full = keys.length >= limit
  return (
    <div className="screen-in">
      <PageHead title="Session keys" sub="Fast keys that trade inside your vault and can never withdraw."
        right={
          <div className="flex flex-wrap gap-2">
            <Button variant="secondary" className="h-12 rounded-full px-4" leadingIcon={RiShieldFlashLine} onClick={() => setQr(true)}>Quick revoke (Privy)</Button>
            <Button variant="secondary" className="h-12 rounded-full px-4" leadingIcon={RiDownload2Line} onClick={() => setImp(true)}>Import key</Button>
            <Button className="h-12 rounded-full px-5" leadingIcon={RiAddLine} disabled={full || demo.viewOnly} title={full ? `${demo.tier} allows ${limit} active key${limit > 1 ? 's' : ''}` : undefined} onClick={() => setNk(true)}>New key</Button>
          </div>
        } />
      <div className="rounded-t-[36px] bg-app-panel px-3 pb-6 pt-3 sm:px-4 sm:pt-4 lg:rounded-[36px]">
        <div className="mb-4 flex flex-wrap items-center gap-3 rounded-[24px] bg-app-tray px-5 py-4">
          <span className="text-headline-regular text-text-primary"><span className="num">{keys.length} of {limit}</span> active keys on {demo.tier}</span>
          <div className="w-40"><Meter aria-label="Keys used" value={(keys.length / limit) * 100} tone={full ? 'warning' : 'accent'} /></div>
          {full && <button onClick={() => go('tier')} className="ml-auto text-body-medium text-accent-600 hover:text-accent-700">Need more keys? See tiers →</button>}
        </div>
        {keys.length === 0 ? (
          <Tray><div className="rounded-[20px] bg-app-tile"><Empty icon={RiKey2Line} title="No session keys yet" text="Create one to trade without signing every trade. Pick Safe if you only swap SOL and USDC." action={<Button leadingIcon={RiAddLine} onClick={() => setNk(true)}>New key</Button>} /></div></Tray>
        ) : (
          <div className="grid gap-4 lg:grid-cols-2 xl:grid-cols-3">
            {keys.map(k => <KeyCard key={k.id} k={k} onRevoke={() => flows.sign({ title: `Revoke “${k.name}”`, summary: [], chunks: 1, done: `“${k.name}” revoked` })} />)}
            {!full && (
              <button onClick={() => setNk(true)} className="flex min-h-[320px] flex-col items-center justify-center gap-3 rounded-[28px] border-2 border-dashed border-app-line text-text-secondary transition-colors duration-150 hover:border-accent-300 hover:text-accent-600">
                <span className="grid size-14 place-items-center rounded-full bg-app-tray"><RiAddLine className="size-7" /></span>
                <span className="text-headline-medium">New key</span>
                <span className="text-body-regular">Safe or Degen in two taps</span>
              </button>
            )}
          </div>
        )}
      </div>
      <NewKeyModal open={nk} onClose={() => setNk(false)} />
      <ImportModal open={imp} onClose={() => setImp(false)} />
      <QuickRevokeModal open={qr} onClose={() => setQr(false)} />
    </div>
  )
}
