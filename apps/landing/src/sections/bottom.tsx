import { useState } from 'react'
import { Check, Plus } from 'lucide-react'
import { Logo } from '@/components/brand'
import { APP_URL, DOCS_URL, EXPLORER_URL, GITHUB_URL, X_URL, Head, Reveal, Rule, VERIFY_URL, Words } from '@/components/frame'
import { Fluted } from '@/components/glass'
import { cn } from '@/lib/utils'
import { SECTIONS, goTo } from '@/lib/sections'

/* ── Tiers (Wyper pricing) ─────────────────────────────────────────────────── */

const tiers = [
  { name: 'Free', note: 'For anyone who wants a quantum-safe wallet', price: '$0', unit: 'nothing to hold', items: ['Enshrinc wallet and vault', 'SHRINCS withdrawals, no fee', 'Network fees paid for you', '1 active session key', '1 % platform fee per trade'] },
  { name: 'Holder', note: 'For people who trade from the vault', price: '$200', unit: 'held in $ENSHRINC', badge: '25 % lower fee', items: ['Everything in Free', '3 active session keys', '0.75 % platform fee per trade', 'Jupiter, pump.fun, PumpSwap', 'Tier applies at once'] },
  { name: 'Pro', note: 'For active traders with several strategies', price: '$2,000', unit: 'held in $ENSHRINC', items: ['Everything in Holder', '10 active session keys', '0.5 % platform fee per trade', 'Per-key caps and allow-lists', 'Revoke any key, any time'] },
]

export function Tiers() {
  return (
    <section id="tiers">
      <div className="pb-12 pt-16 md:pb-[80px] md:pt-[96px]">
        <Head eyebrow="Tiers" title="Free to hold. Cheaper to trade." lede="Withdrawals and deposits never have a platform fee. Your tier only sets the trading fee and how many session keys you can run." />
      </div>
      <Rule marks={[33.333, 66.666]} />
      <div className="grid md:grid-cols-3">
        {tiers.map((t, i) => {
          const dark = i === 1
          return (
            <Reveal kind="clip" key={t.name} delay={i * 0.12} className={cn('relative overflow-hidden px-6 pb-16 pt-6 md:pb-[88px]', dark ? 'bg-ink text-white' : 'bg-white', i > 0 && !dark && 'border-t border-line md:border-t-0')}>
              {dark && <Fluted tone="dark" ribs={9} />}
              <div className="relative flex items-center justify-between">
                <h3 className="text-[22px] leading-[28.6px] tracking-[-.1px]">{t.name}</h3>
                {t.badge && <span className="rounded-[2px] bg-[#e0d1ff] px-2 py-0.5 text-[12px] uppercase leading-[18px] tracking-[.1px] text-ink">{t.badge}</span>}
              </div>
              <p className={cn('relative mt-2 text-[14px] leading-[21px]', dark ? 'text-white/85' : 'text-muted-foreground')}>{t.note}</p>
              <div className="relative mt-6 flex items-baseline gap-3">
                <span className="h-display text-[40px] leading-[52px]">{t.price}</span>
                <span className={cn('text-[14px]', dark ? 'text-white/70' : 'text-muted-foreground')}>/ {t.unit}</span>
              </div>
              <a href={APP_URL} className={cn('btn relative mt-5 w-full', dark ? 'btn-primary' : 'btn-dark')}>Open app</a>
              <p className={cn('eyebrow relative mt-10', dark ? 'text-white/80' : 'text-muted-foreground')}>Includes</p>
              <ul className="relative mt-4 space-y-3">
                {t.items.map(it => (
                  <li key={it} className="flex items-center gap-4 text-[14px] leading-[22px]"><Check className={cn('size-4 shrink-0 stroke-[1.75]', dark ? 'text-lavender' : 'text-ink')} />{it}</li>
                ))}
              </ul>
            </Reveal>
          )
        })}
      </div>
      <Rule marks={[33.333, 66.666]} />
      <p className="mx-auto max-w-[720px] px-6 py-6 text-center text-[12px] leading-[18px] text-muted-foreground">
        Tier is based on the dollar value of $ENSHRINC on your login wallet at the current price. During the beta everyone gets the tier set by Enshrinc. $ENSHRINC gives access to features only: no staking, no voting, no fee sharing, and nothing here promises a return.
      </p>
      <Rule full />
    </section>
  )
}

/* ── FAQ ──────────────────────────────────────────────────────────────────── */

const faq = [
  ['Is Enshrinc custodial?', 'No. Only your SHRINCS key, made from your 24 words in your browser, can move money out of your wallet. Enshrinc never sees it.'],
  ['What if Enshrinc goes offline?', 'Your funds stay in the on-chain program. The code is open, so a withdrawal can be built and signed without our servers.'],
  ['What can someone do with a stolen session key?', 'Only trade inside your wallet, within that key’s limits, until it expires or you revoke it. It cannot withdraw.'],
  ['I lost my 24 words. Can you help?', 'No one can. The wallet is built so that nobody, including Enshrinc, can withdraw without them. If you are still logged in on a device, withdraw everything to a new wallet now.'],
  ['Why do I need to log in?', 'The login identifies your account and gives you a guardian wallet that can revoke session keys. It cannot withdraw and cannot block a withdrawal.'],
  ['Why is a signature sometimes slower?', 'The fast 725-byte signature works 4,096 times per wallet. After that the larger stateless signature takes a little longer to upload and verify, but it works forever.'],
]

export function Faq() {
  const [open, setOpen] = useState(0)
  return (
    <section id="faq">
      <div className="pb-12 pt-16 md:pb-[56px] md:pt-[96px]">
        <Head eyebrow="FAQ" title="Everything you need to know" lede="Custody, keys, limits and what happens if we disappear. More in the user guide." />
      </div>
      <div className="mx-auto max-w-[700px] px-4 pb-24 md:pb-[120px]">
        <div className="border border-line bg-white">
          {faq.map(([q, a], i) => (
            <div key={q} className={cn(i > 0 && 'border-t border-line')}>
              <button onClick={() => setOpen(o => (o === i ? -1 : i))} aria-expanded={open === i} className="flex w-full items-center justify-between gap-6 px-6 py-[25px] text-left text-[16px] leading-[21px] text-ink">
                {q}
                <Plus className={cn('size-[18px] shrink-0 stroke-[1.5] transition-transform duration-300', open === i && 'rotate-45')} />
              </button>
              <div className={cn('grid transition-[grid-template-rows,opacity] duration-500 ease-[cubic-bezier(.22,1,.36,1)]', open === i ? 'grid-rows-[1fr] opacity-100' : 'grid-rows-[0fr] opacity-0')}>
                  <div className="overflow-hidden">
                    <p className="border-t border-line px-6 py-6 text-[15px] leading-6 text-soft">{a}</p>
                  </div>
              </div>
            </div>
          ))}
        </div>
      </div>
      <Rule full />
    </section>
  )
}

/* ── CTA (Wyper violet block with moving glass stripes) ───────────────────── */

export function Cta() {
  return (
    <section>
      <div className="h-24 md:h-40" />
      <Rule full />
      <div className="relative overflow-hidden bg-brand px-6 py-24 text-center md:py-[118px]">
        <Fluted tone="cta" ribs={26} />
        <div className="relative mx-auto max-w-[680px]">
          <Words text="Move your SOL somewhere quantum-safe" className="h-display text-[34px] leading-[1.1] text-white md:text-[44px]" />
          <Reveal kind="up" delay={0.35}><p className="mt-4 text-[16px] leading-6 text-white/85">Create a wallet in a couple of minutes. Deposit from any wallet or exchange, and withdraw whenever you want, with no platform fee.</p></Reveal>
          <Reveal kind="up" delay={0.5} className="mt-8 flex flex-wrap justify-center gap-3">
            <a href={APP_URL} className="btn btn-dark">Open app</a>
            <a href={DOCS_URL} className="btn bg-white/12 text-white shadow-[0_0_0_1px_rgba(255,255,255,.28)] backdrop-blur hover:bg-white/20">Read the guide</a>
          </Reveal>
        </div>
      </div>
      <Rule full />
    </section>
  )
}

export function Footer() {
  const resources = [['Open app', APP_URL], ['User guide', DOCS_URL], ['GitHub', GITHUB_URL], ['Verified build', VERIFY_URL], ['Program on Explorer', EXPLORER_URL]] as const
  const link = 'text-[14px] text-soft transition-colors hover:text-ink'
  return (
    <footer className="relative overflow-hidden">
      <Fluted tone="foot" ribs={24} className="top-auto h-[62%]" />
      <div className="relative grid gap-10 px-6 pb-[200px] pt-10 sm:grid-cols-2 md:grid-cols-[1.4fr_1fr_1fr_1fr] md:pb-[260px]">
        <div>
          <a href="#top" onClick={e => goTo('top', e)} aria-label="Back to top"><Logo /></a>
          <p className="mt-4 text-[14px] text-soft">© 2026 Enshrinc contributors · MIT</p>
          <p className="mt-2 max-w-[320px] text-[13px] leading-5 text-muted-foreground">Not financial advice. Smart contracts carry risk; an external audit is on the roadmap.</p>
        </div>
        <div>
          <p className="eyebrow">Product</p>
          <ul className="mt-4 space-y-2.5">
            {SECTIONS.map(s => <li key={s.id}><a href={`#${s.id}`} onClick={e => goTo(s.id, e)} className={link}>{s.label}</a></li>)}
          </ul>
        </div>
        <div>
          <p className="eyebrow">Resources</p>
          <ul className="mt-4 space-y-2.5">
            {resources.map(([t, u]) => <li key={t}><a href={u} {...(u === APP_URL || u === DOCS_URL ? {} : { target: '_blank', rel: 'noreferrer' })} className={link}>{t}</a></li>)}
          </ul>
        </div>
        <div>
          <p className="eyebrow">Community</p>
          <ul className="mt-4 space-y-2.5">
            <li><a href={X_URL} target="_blank" rel="noreferrer" className={link}>X (Twitter) · @Enshrinc</a></li>
            <li><a href={`${GITHUB_URL}/blob/main/SECURITY.md`} target="_blank" rel="noreferrer" className={link}>Report a vulnerability</a></li>
            <li><a href="#top" onClick={e => goTo('top', e)} className={link}>Back to top ↑</a></li>
          </ul>
        </div>
      </div>
    </footer>
  )
}
