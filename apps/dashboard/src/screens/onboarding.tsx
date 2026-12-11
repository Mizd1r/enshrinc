/* Onboarding (spec 5.2): intro → 24 words → check → password → creating on-chain
   → "secured by SHRINCS" moment. Restore with 24 words as a branch. */
import { useEffect, useMemo, useState } from 'react'
import QRCode from 'qrcode'
import { RiAlarmWarningLine, RiArrowLeftLine, RiCheckLine, RiExternalLinkLine, RiEyeLine, RiFileCopyLine, RiShieldCheckLine } from '@remixicon/react'
import { cx } from '@/utils/cx'
import { Button } from '@/components/base/buttons/button'
import { Input } from '@/components/base/input/input'
import { Textarea } from '@/components/base/textarea/textarea'
import { toast } from '@/components/base/toast/toast'
import { WALLET, useStore } from '@/src/lib/store'
import { Mark, Shield } from '@/src/ui/kit'
import { AuthFrame } from './login'

const WORDS = 'orbit lattice velvet harbor quantum ember shrine copper meadow signal falcon tundra prism anchor willow crystal ledger amber nova granite echo summit tidal vault'.split(' ')
type Step = 'intro' | 'words' | 'check' | 'password' | 'creating' | 'done' | 'restore' | 'restore-pw'

function Steps({ n }: { n: number }) {
  return <div className="mb-8 flex gap-1.5">{[0, 1, 2, 3, 4].map(i => <span key={i} className={cx('h-1 flex-1 rounded-full transition-colors duration-500', i <= n ? 'bg-accent-500' : 'bg-app-tray')} />)}</div>
}

function Creating({ onDone }: { onDone: () => void }) {
  const items = ['Deriving your SHRINCS key in this browser', 'Encrypting it with your password', 'Creating your vault on Solana', 'Registering the 48-byte public key', 'Confirmed']
  const [i, setI] = useState(0)
  useEffect(() => { const t = setInterval(() => setI(v => { if (v >= items.length - 1) { clearInterval(t); setTimeout(onDone, 500); return v } return v + 1 }), 800); return () => clearInterval(t) }, [])
  return (
    <ol className="flex flex-col gap-1">
      {items.map((s, n) => (
        <li key={s} className="flex items-center gap-3 rounded-2xl px-1 py-2.5">
          <span className={cx('grid size-7 shrink-0 place-items-center rounded-full transition-colors duration-300', n < i || n === items.length - 1 && i === n ? 'bg-accent-500 text-white' : n === i ? 'bg-accent-100 ring-2 ring-accent-300' : 'bg-app-tray')}>
            {(n < i || (n === items.length - 1 && i === n)) ? <RiCheckLine className="size-4" /> : n === i ? <span className="size-3.5 animate-spin rounded-full border-2 border-accent-300 border-t-accent-600" /> : null}
          </span>
          <span className={cx('text-headline-regular', n <= i ? 'text-text-primary' : 'text-text-tertiary')}>{s}</span>
        </li>
      ))}
    </ol>
  )
}

export default function Onboarding() {
  const { go, set } = useStore()
  const [step, setStep] = useState<Step>('intro')
  const [ack, setAck] = useState(false)
  const ask = useMemo(() => [3, 11, 19], [])
  const [answers, setAnswers] = useState(['', '', ''])
  const [checkErr, setCheckErr] = useState(false)
  const [pw, setPw] = useState(''), [pw2, setPw2] = useState('')
  const [qr, setQr] = useState('')
  const [phrase, setPhrase] = useState('')
  useEffect(() => { QRCode.toString(WALLET.address, { type: 'svg', margin: 0 }).then(setQr) }, [])
  const phraseCount = phrase.trim().split(/\s+/).filter(Boolean).length

  const side = (
    <>
      <div className="mb-auto mt-8 grid grid-cols-4 gap-2 opacity-90">
        {WORDS.map((w, i) => <span key={w} className="rounded-xl bg-white/10 px-3 py-2 font-mono text-caption-1-regular text-white/70 backdrop-blur-sm">{String(i + 1).padStart(2, '0')} ••••••</span>)}
      </div>
      <p className="font-display text-[40px] font-semibold leading-[1.05]">24 words. One key. Nobody else.</p>
      <p className="mt-4 max-w-md text-headline-regular text-white/80">Your SHRINCS key is made from your words right here. It never reaches a server, ours included.</p>
    </>
  )

  return (
    <AuthFrame side={side}>
      <div key={step} className="screen-in">
        {step === 'intro' && (
          <>
            <Steps n={0} />
            <h1 className="font-display text-[40px] font-semibold leading-[1.05] tracking-[-0.02em] text-text-primary">Create your quantum-safe wallet</h1>
            <ul className="mt-8 flex flex-col gap-3">
              {['Your Privy login only identifies you. Money never moves through it.', 'Withdrawals and transfers need a SHRINCS signature made on this device.', 'Session keys can trade inside the wallet but can never withdraw.'].map((t, i) => (
                <li key={t} className="flex gap-3 rounded-[20px] bg-app-tray p-4 text-headline-regular text-text-primary">
                  <span className="grid size-7 shrink-0 place-items-center rounded-full bg-app-tile text-caption-1-semibold text-accent-700">{i + 1}</span>{t}
                </li>
              ))}
            </ul>
            <div className="mt-8 flex flex-col gap-3 sm:flex-row">
              <Button className="h-14 flex-1 rounded-full text-[17px]" onClick={() => setStep('words')}>Create quantum wallet</Button>
              <Button variant="secondary" className="h-14 flex-1 rounded-full text-[17px]" onClick={() => setStep('restore')}>I have 24 words</Button>
            </div>
          </>
        )}

        {step === 'words' && (
          <>
            <Steps n={1} />
            <h1 className="font-display text-[36px] font-semibold leading-[1.1] text-text-primary">Your 24 words</h1>
            <p className="mt-2 text-headline-regular text-text-secondary">Write these words down on paper, in order.</p>
            <div className="mt-5 grid grid-cols-3 gap-2 sm:grid-cols-4">
              {WORDS.map((w, i) => (
                <span key={w} className="flex items-baseline gap-2 rounded-xl bg-app-tray px-3 py-2.5">
                  <span className="num w-5 text-caption-1-regular text-text-tertiary">{i + 1}</span>
                  <span className="text-body-medium text-text-primary">{w}</span>
                </span>
              ))}
            </div>
            <div className="mt-5 flex gap-3 rounded-2xl bg-down-soft p-4 text-body-regular text-down">
              <RiAlarmWarningLine className="mt-0.5 size-5 shrink-0" />
              <span><b className="font-semibold">Without these words nobody can ever withdraw your money</b>, including Enshrinc, and they can’t be recovered. Don’t screenshot them and don’t store them online. This is the only time they are shown.</span>
            </div>
            <label className="mt-4 flex cursor-pointer items-center gap-3 text-body-medium text-text-primary">
              <input type="checkbox" className="size-4 accent-[#7c42fa]" checked={ack} onChange={e => setAck(e.target.checked)} />I wrote all 24 words on paper
            </label>
            <Button className="mt-6 h-14 w-full rounded-full text-[17px]" disabled={!ack} onClick={() => setStep('check')}>Continue</Button>
          </>
        )}

        {step === 'check' && (
          <>
            <Steps n={2} />
            <h1 className="font-display text-[36px] font-semibold leading-[1.1] text-text-primary">Check your words</h1>
            <p className="mt-2 text-headline-regular text-text-secondary">Type these words from your paper copy.</p>
            <div className="mt-6 flex flex-col gap-3">
              {ask.map((n, j) => <Input key={n} label={`Word #${n + 1}`} value={answers[j]} onChange={v => { const a = [...answers]; a[j] = v.trim().toLowerCase(); setAnswers(a); setCheckErr(false) }} autoComplete="off" placeholder={j === 0 ? `hint: ${WORDS[n]}` : ''} />)}
            </div>
            {checkErr && <p className="screen-in mt-3 text-body-regular text-down">At least one word does not match. Check your paper copy.</p>}
            <div className="mt-6 flex gap-3">
              <Button variant="secondary" className="h-14 rounded-full px-5" leadingIcon={RiArrowLeftLine} onClick={() => setStep('words')}>Back to words</Button>
              <Button className="h-14 flex-1 rounded-full text-[17px]" onClick={() => ask.every((n, j) => answers[j] === WORDS[n]) ? setStep('password') : setCheckErr(true)}>Continue</Button>
            </div>
            <button className="mt-3 text-caption-1-regular text-text-tertiary underline" onClick={() => setAnswers(ask.map(n => WORDS[n]))}>Demo: fill correct words</button>
          </>
        )}

        {(step === 'password' || step === 'restore-pw') && (
          <>
            <Steps n={3} />
            <h1 className="font-display text-[36px] font-semibold leading-[1.1] text-text-primary">Set a device password</h1>
            <p className="mt-2 text-headline-regular text-text-secondary">It encrypts your key in this browser. You’ll type it to sign.</p>
            <form className="mt-6 flex flex-col gap-3" onSubmit={e => { e.preventDefault(); if (pw.length >= 8 && pw === pw2) setStep('creating') }}>
              <Input label="Password" type="password" value={pw} onChange={setPw} hint="At least 8 characters." />
              <Input label="Repeat password" type="password" value={pw2} onChange={setPw2} isInvalid={pw2.length > 0 && pw !== pw2} errorMessage="Passwords do not match." />
              <Button type="submit" className="mt-3 h-14 rounded-full text-[17px]" disabled={pw.length < 8 || pw !== pw2}>{step === 'restore-pw' ? 'Restore wallet' : 'Create wallet'}</Button>
            </form>
          </>
        )}

        {step === 'creating' && (
          <>
            <Steps n={4} />
            <h1 className="font-display text-[36px] font-semibold leading-[1.1] text-text-primary">Creating your wallet</h1>
            <p className="mb-6 mt-2 text-headline-regular text-text-secondary">This takes a few seconds. Keep this tab open.</p>
            <Creating onDone={() => setStep('done')} />
          </>
        )}

        {step === 'done' && (
          <div className="flex flex-col items-center text-center">
            <div className="pop relative grid size-28 place-items-center rounded-full bg-[radial-gradient(circle_at_30%_25%,#ac7ffb,#5e25e4)] text-white shadow-[0_20px_60px_-10px_rgba(124,66,250,.6)]">
              <Mark className="size-12" />
              <span className="absolute -bottom-1 -right-1 grid size-9 place-items-center rounded-full bg-up text-white ring-4 ring-app-panel"><RiCheckLine className="size-5" /></span>
            </div>
            <h1 className="font-display mt-8 text-[40px] font-semibold leading-[1.05] text-text-primary">Your wallet is live</h1>
            <Shield className="mt-4" />
            <div className="mt-6 flex w-full items-center gap-4 rounded-[24px] bg-app-tray p-4 text-left">
              <div className="size-24 shrink-0 rounded-2xl bg-white p-2 [&_svg]:size-full" dangerouslySetInnerHTML={{ __html: qr }} />
              <div className="min-w-0">
                <p className="text-caption-1-regular text-text-tertiary">Wallet address</p>
                <p className="mt-1 break-all font-mono text-body-2-regular text-text-primary">{WALLET.address}</p>
                <div className="mt-2 flex gap-3 text-body-medium">
                  <button className="inline-flex items-center gap-1 text-accent-600" onClick={() => { navigator.clipboard?.writeText(WALLET.address).catch(() => {}); toast.success('Address copied') }}><RiFileCopyLine className="size-4" />Copy</button>
                  <a className="inline-flex items-center gap-1 text-accent-600" href={`https://solscan.io/account/${WALLET.address}`} target="_blank" rel="noreferrer"><RiExternalLinkLine className="size-4" />Solscan</a>
                </div>
              </div>
            </div>
            <Button className="mt-6 h-14 w-full rounded-full text-[17px]" leadingIcon={RiShieldCheckLine} onClick={() => { set({ viewOnly: false, empty: true }); go('home') }}>Open my wallet</Button>
          </div>
        )}

        {step === 'restore' && (
          <>
            <Steps n={1} />
            <h1 className="font-display text-[36px] font-semibold leading-[1.1] text-text-primary">Restore with 24 words</h1>
            <p className="mt-2 text-headline-regular text-text-secondary">Paste all words at once or type them with spaces.</p>
            <Textarea label="Your 24 words" value={phrase} onChange={setPhrase} className="mt-6" rows={5} placeholder="word1 word2 word3 …" />
            <p className={cx('num mt-2 text-caption-1-medium', phraseCount === 24 ? 'text-up' : 'text-text-tertiary')}>{phraseCount} / 24 words</p>
            <div className="mt-6 flex gap-3">
              <Button variant="secondary" className="h-14 rounded-full px-5" leadingIcon={RiArrowLeftLine} onClick={() => setStep('intro')}>Back</Button>
              <Button className="h-14 flex-1 rounded-full text-[17px]" disabled={phraseCount !== 24} onClick={() => setStep('restore-pw')}>Continue</Button>
            </div>
            <button className="mt-3 text-caption-1-regular text-text-tertiary underline" onClick={() => setPhrase(WORDS.join(' '))}>Demo: paste sample words</button>
            <button onClick={() => { set({ viewOnly: true }); go('home') }} className="mt-8 flex w-full items-center gap-3 rounded-[20px] bg-app-tray p-4 text-left">
              <RiEyeLine className="size-5 text-foreground-icon-secondary" />
              <span><span className="block text-body-medium text-text-primary">View balances without signing</span><span className="block text-caption-1-regular text-text-secondary">Opens View only. Restore later from Security.</span></span>
            </button>
          </>
        )}
      </div>
    </AuthFrame>
  )
}
