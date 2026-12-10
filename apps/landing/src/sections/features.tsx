import { AnimatePresence, motion } from 'motion/react'
import { useEffect, useState } from 'react'
import { KeyRound, ShieldCheck, Zap } from 'lucide-react'
import { DashboardSlot } from '@/components/dashboard-slot'
import { Head, Reveal, Rule } from '@/components/frame'
import { cn } from '@/lib/utils'

const tabs = [
  { icon: ShieldCheck, title: 'Quantum-safe withdrawals', text: 'Funds leave the vault only with a SHRINCS signature. No ed25519 key, admin or relayer can move them.', variant: 'wallet' as const },
  { icon: Zap, title: 'Session keys for trading', text: 'Trade through Jupiter, pump.fun and PumpSwap with a fast key that has hard on-chain limits.', variant: 'terminal' as const },
  { icon: KeyRound, title: 'Your key, your browser', text: 'A 24-word phrase makes the key locally in WASM. It never reaches a server, ours included.', variant: 'keys' as const },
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
      <div className="pb-16 pt-24 md:pb-20 md:pt-[150px]">
        <Head eyebrow="Features" title="Only you can move your money" lede="Enshrinc keeps funds in an on-chain vault that answers to one hash-based key. Trading stays fast, and withdrawals stay yours." />
      </div>
      <Rule />
      <div className="grid md:grid-cols-3" onMouseEnter={() => setPaused(true)} onMouseLeave={() => setPaused(false)}>
        {tabs.map((t, i) => (
          <button key={t.title} onClick={() => setActive(i)}
            className={cn('relative bg-white px-6 pb-6 pt-12 text-left transition-colors md:pb-8', i > 0 && 'border-t border-line md:border-l md:border-t-0', active !== i && 'bg-background hover:bg-white')}>
            <span className="absolute left-0 top-0 h-[2px] w-full overflow-hidden">
              {active === i && (
                <motion.span key={`${active}-${paused}`} className="block h-full bg-ink" initial={{ width: paused ? '100%' : '0%' }} animate={{ width: '100%' }} transition={{ duration: paused ? 0 : DURATION / 1000, ease: 'linear' }} />
              )}
            </span>
            <t.icon className={cn('size-5 stroke-[1.5] transition-colors', active === i ? 'text-brand' : 'text-ink')} />
            <h3 className="mt-8 text-[22px] leading-[28.6px] tracking-[-.1px] text-ink">{t.title}</h3>
            <p className={cn('mt-3 max-w-[300px] text-[16px] leading-6 transition-colors', active === i ? 'text-ink' : 'text-soft')}>{t.text}</p>
          </button>
        ))}
      </div>
      <Rule />
      <div className="relative overflow-hidden bg-[#0a0a0a] px-4 py-8 md:px-[220px] md:py-5">
        <div aria-hidden className="pointer-events-none absolute inset-x-0 bottom-0 h-2/3 bg-[radial-gradient(60%_80%_at_50%_100%,rgba(124,66,250,.38),rgba(48,5,157,.18)_45%,transparent_75%)]" />
        <Reveal y={30} className="relative">
          <AnimatePresence mode="wait">
            <motion.div key={active} initial={{ opacity: 0, y: 14 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, y: -10 }} transition={{ duration: 0.45, ease: [0.22, 1, 0.36, 1] }}>
              <DashboardSlot dark variant={tabs[active].variant} />
            </motion.div>
          </AnimatePresence>
        </Reveal>
      </div>
      <Rule />
    </section>
  )
}
