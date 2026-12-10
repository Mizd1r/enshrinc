import { AnimatePresence, motion } from 'motion/react'
import { useState } from 'react'
import { Atom, Boxes, Feather, Repeat2, ShieldCheck } from 'lucide-react'
import { Mark } from '@/components/brand'
import { Cross, Head, Rule } from '@/components/frame'
import { ExposedIllustration } from '@/illustrations/iso/trees'
import { cn } from '@/lib/utils'

/* Wyper's testimonial block, used for the "why" story. Each logo cell opens one fact. */
const facts = [
  {
    name: 'Solana', icon: Boxes,
    quote: 'On Solana your public key is your address. A large enough quantum computer running Shor’s algorithm can turn that address back into a private key. Every ed25519 balance becomes spendable by someone else, and there is no time left to move it.',
    who: 'The problem', role: 'Why curve-based keys are exposed',
  },
  {
    name: 'SHRINCS', icon: Atom,
    quote: 'SHRINCS is the hash-based signature scheme proposed for Bitcoin. Its security rests on SHA-256 alone. Quantum computers only weaken hashes quadratically, so the math that protects your vault stays standing.',
    who: 'The fix', role: 'Hash-based, not curve-based',
  },
  {
    name: 'Pinocchio', icon: Feather,
    quote: 'The whole program is 68 KB, written in Pinocchio with no Anchor and no allocator. A full SHRINCS withdrawal is verified on-chain in one transaction for about 57,000 compute units.',
    who: 'The engineering', role: 'Small, cheap, one transaction',
  },
  {
    name: 'OtterSec', icon: ShieldCheck,
    quote: 'The mainnet program is a reproducible build of the open repository, checked by OtterSec with solana-verify. Anyone can rebuild it and compare the executable hash byte for byte.',
    who: 'The proof', role: 'Verified build, MIT licensed',
  },
  {
    name: 'Jupiter', icon: Repeat2,
    quote: 'Quantum-safe does not mean slow. A session key trades through Jupiter, pump.fun and PumpSwap inside limits you signed, and everything it buys lands back in your vault.',
    who: 'The daily use', role: 'Trading without giving up custody',
  },
]

export function Why() {
  const [i, setI] = useState(0)
  const f = facts[i]
  return (
    <section id="why">
      <div className="pb-16 pt-24 md:pb-20 md:pt-[120px]">
        <Head eyebrow="Why quantum-safe" title="The day the curve breaks, your vault won't" lede="Quantum computers are a question of when, not if. Funds signed for with ed25519 can't be rescued after the fact. Funds in Enshrinc never depended on it." />
      </div>
      <Rule />
      <div className="grid md:grid-cols-[240px_1fr_240px]">
        <div className="dots hidden opacity-70 md:block" />
        <div className="relative min-h-[400px] overflow-hidden border-line bg-white px-6 py-6 md:border-x">
          <Cross className="left-0 top-0 hidden md:block" /><Cross className="left-full top-0 hidden md:block" />
          <AnimatePresence mode="wait">
            <motion.div key={i} initial={{ opacity: 0, y: 10, filter: 'blur(4px)' }} animate={{ opacity: 1, y: 0, filter: 'blur(0px)' }} exit={{ opacity: 0, y: -8, filter: 'blur(4px)' }} transition={{ duration: 0.4 }} className="flex h-full min-h-[352px] flex-col">
              <p className="max-w-[570px] text-pretty text-[18px] leading-[29px] text-ink">{f.quote}</p>
              <div className="mt-auto flex items-center gap-3 pt-10">
                <span className="grid size-12 place-items-center rounded-full bg-ink shadow-[0_0_0_1px_#e5e5e5,0_0_0_3px_#fff_inset]"><Mark className="size-5 text-white" /></span>
                <span>
                  <span className="block text-[16px] leading-6 text-ink">{f.who}</span>
                  <span className="block text-[16px] leading-6 text-soft">{f.role}</span>
                </span>
              </div>
            </motion.div>
          </AnimatePresence>
          <ExposedIllustration className="pointer-events-none absolute -bottom-4 right-2 hidden w-[230px] opacity-90 lg:block" />
        </div>
        <div className="dots hidden opacity-70 md:block" />
      </div>
      <Rule />
      <div className="grid grid-cols-2 md:grid-cols-5">
        {facts.map((x, k) => (
          <button key={x.name} onClick={() => setI(k)} aria-pressed={i === k}
            className={cn('group flex h-[88px] items-center justify-center gap-2.5 transition-colors', k > 0 && 'border-l border-line', k >= 2 && 'border-t border-line md:border-t-0', k === 2 && 'border-l-0 md:border-l', k === 4 && 'col-span-2 border-l-0 md:col-span-1 md:border-l', i === k ? 'bg-white text-ink' : 'text-[#a3a3a3] hover:text-[#525252]')}>
            <x.icon className={cn('size-6 stroke-[1.6]', i === k && 'text-brand')} />
            <span className="text-[17px] font-medium tracking-[-.01em]">{x.name}</span>
          </button>
        ))}
      </div>
      <Rule />
    </section>
  )
}
