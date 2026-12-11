import { useEffect, useState } from 'react'
import { KeyRound, ShieldCheck, Zap } from 'lucide-react'
import { DashboardSlot } from '@/components/dashboard-slot'
import { Head, Reveal, Rule } from '@/components/frame'
import { Fluted } from '@/components/glass'
import { cn } from '@/lib/utils'

const tabs = [
  { icon: ShieldCheck, title: 'Quantum-safe withdrawals', text: 'Funds leave the vault only with a SHRINCS signature. No ed25519 key, admin or relayer can move them.', variant: 'wallet' as const, shot: 'send', alt: 'Send and withdraw: review and sign with your SHRINCS key' },
  { icon: Zap, title: 'Session keys for trading', text: 'Trade through Jupiter, pump.fun and PumpSwap with a fast key that has hard on-chain limits.', variant: 'terminal' as const, shot: 'trade', alt: 'Trading terminal with session key limits' },
  { icon: KeyRound, title: 'Your key, your browser', text: 'A 24-word phrase makes the key locally in WASM. It never reaches a server, ours included.', variant: 'keys' as const, shot: 'onboarding-done', alt: 'Wallet created and secured by SHRINCS' },
]
const DURATION = 6000

export function Features() {
  const [active, setActive] = useState(0)
  const [paused, setPaused] = useState(false)
  useEffect(() => {
    if (paused) return
    const t = setTimeout(() => setActive(a => (a + 1) % tabs.length), DURATION)
    return () => clearTimeout(t)
  }, [active, paused])

  return (
    <section id="features">
      <div className="pb-16 pt-28 md:pb-[104px] md:pt-[176px]">
        <Head eyebrow="Features" title="Only you can move your money" lede="Enshrinc keeps funds in an on-chain vault that answers to one hash-based key. Trading stays fast, and withdrawals stay yours." />
      </div>
      <Rule marks={[33.333, 66.666]} />
      <div className="grid md:grid-cols-3" onMouseEnter={() => setPaused(true)} onMouseLeave={() => setPaused(false)}>
        {tabs.map((t, i) => (
          <Reveal as="button" kind="clip" delay={i * 0.1} key={t.title} onClick={() => setActive(i)}
            className={cn('relative bg-white px-6 pb-6 pt-12 text-left transition-colors md:pb-8', i > 0 && 'border-t border-line md:border-l md:border-t-0', active !== i && 'bg-background hover:bg-white')}>
            <span className="absolute left-0 top-0 h-[2px] w-full overflow-hidden">
              {active === i && (
                <span key={active} className="tab-progress block h-full origin-left bg-ink" style={{ animationDuration: `${DURATION}ms`, animationPlayState: paused ? 'paused' : 'running' }} />
              )}
            </span>
            <t.icon className={cn('size-5 stroke-[1.5] transition-colors', active === i ? 'text-brand' : 'text-ink')} />
            <h3 className="mt-8 text-[22px] leading-[28.6px] tracking-[-.1px] text-ink">{t.title}</h3>
            <p className={cn('mt-3 max-w-[300px] text-[16px] leading-6 transition-colors', active === i ? 'text-ink' : 'text-soft')}>{t.text}</p>
          </Reveal>
        ))}
      </div>
      <Rule marks={[33.333, 66.666]} />
      <div className="relative overflow-hidden bg-[#0a0a0a] px-4 py-8 md:px-[220px] md:py-5">
        <Fluted tone="dark" ribs={20} />
        <Reveal kind="scale" className="relative">
          <div key={active} className="swap-in">
            <DashboardSlot dark variant={tabs[active].variant} shot={tabs[active].shot} alt={tabs[active].alt} />
          </div>
        </Reveal>
      </div>
      <Rule full />
    </section>
  )
}
