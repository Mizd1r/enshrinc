import { motion } from 'motion/react'
import { useEffect, useState } from 'react'
import { ArrowUpRight, Menu, X } from 'lucide-react'
import { Logo } from '@/components/brand'
import { DashboardSlot } from '@/components/dashboard-slot'
import { APP_URL, DOCS_URL, Rule, VERIFY_URL } from '@/components/frame'
import { cn } from '@/lib/utils'

const links = [
  ['Features', '#features'],
  ['How it works', '#how'],
  ['Security', '#security'],
  ['Tiers', '#tiers'],
  ['FAQ', '#faq'],
] as const

export function Nav() {
  const [scrolled, setScrolled] = useState(false)
  const [open, setOpen] = useState(false)
  useEffect(() => {
    const on = () => setScrolled(window.scrollY > 8)
    on(); window.addEventListener('scroll', on, { passive: true })
    return () => window.removeEventListener('scroll', on)
  }, [])
  return (
    <header className={cn('sticky top-0 z-50 border-b transition-colors duration-300', scrolled || open ? 'border-line bg-background/90 backdrop-blur-md' : 'border-transparent bg-background')}>
      <div className="flex h-[62px] items-center justify-between px-5 md:px-6">
        <a href="#top" aria-label="Enshrinc home"><Logo /></a>
        <nav className="absolute left-1/2 hidden -translate-x-1/2 gap-6 lg:flex">
          {links.map(([t, h]) => (
            <a key={h} href={h} className="text-[14px] leading-[21px] text-soft transition-colors hover:text-ink">{t}</a>
          ))}
        </nav>
        <div className="flex items-center gap-3">
          <a href={APP_URL} className="btn btn-primary btn-sm hidden sm:inline-flex">Open app</a>
          <button className="grid size-9 place-items-center rounded-md lg:hidden" aria-label="Menu" onClick={() => setOpen(o => !o)}>
            {open ? <X className="size-5" /> : <Menu className="size-5" />}
          </button>
        </div>
      </div>
      {open && (
        <div className="border-t border-line px-5 pb-5 lg:hidden">
          {links.map(([t, h]) => (
            <a key={h} href={h} onClick={() => setOpen(false)} className="block border-b border-line py-3.5 text-[15px] text-ink">{t}</a>
          ))}
          <a href={APP_URL} className="btn btn-primary mt-4 w-full">Open app</a>
        </div>
      )}
    </header>
  )
}

const ease = [0.22, 1, 0.36, 1] as const
const rise = (d: number) => ({ initial: { opacity: 0, y: 20, filter: 'blur(8px)' }, animate: { opacity: 1, y: 0, filter: 'blur(0px)' }, transition: { duration: 0.9, delay: d, ease } })

export function Hero() {
  return (
    <section id="top" className="relative overflow-hidden">
      <div className="mx-auto flex max-w-[920px] flex-col items-center px-5 pt-20 text-center md:pt-[72px]">
        <motion.a {...rise(0)} href={VERIFY_URL} target="_blank" rel="noreferrer"
          className="group inline-flex items-center gap-2 rounded-full bg-background px-3.5 py-1 text-[12px] leading-[18px] tracking-[.1px] text-soft shadow-[0_0_0_1px_#e5e5e5] transition-shadow hover:shadow-[0_0_0_1px_#c6b2ff]">
          <span className="relative flex size-1.5"><span className="absolute inline-flex size-full animate-ping rounded-full bg-brand opacity-60" /><span className="relative inline-flex size-1.5 rounded-full bg-brand" /></span>
          Live on Solana mainnet · verified build
          <ArrowUpRight className="size-3 opacity-50 transition-transform group-hover:-translate-y-px group-hover:translate-x-px" />
        </motion.a>
        <motion.h1 {...rise(0.08)} className="h-display mt-5 text-balance text-[40px] leading-[1.02] text-ink sm:text-[50px] md:text-[60px]">
          A Solana wallet a quantum computer can't open
        </motion.h1>
        <motion.p {...rise(0.16)} className="mt-5 max-w-[520px] text-pretty text-[16px] leading-6 text-soft md:text-[17px] md:leading-[26px]">
          Your SOL moves only with a post-quantum SHRINCS signature. The key is made from 24 words in your browser, and the on-chain program checks every withdrawal.
        </motion.p>
        <motion.div {...rise(0.24)} className="mt-8 flex flex-wrap items-center justify-center gap-3">
          <a href={APP_URL} className="btn btn-primary">Open app</a>
          <a href={DOCS_URL} className="btn btn-light">Read the guide</a>
        </motion.div>
      </div>
      <motion.div
        initial={{ opacity: 0, y: 60, scale: 0.97 }}
        animate={{ opacity: 1, y: 0, scale: 1 }}
        transition={{ duration: 1.2, delay: 0.35, ease }}
        className="relative mx-auto mt-14 max-w-[960px] px-4 pb-16 md:mt-[52px] md:pb-[88px]"
      >
        {/* soft brand glow behind the device, rising from below (brandbook: light comes from the bottom) */}
        <div aria-hidden className="pointer-events-none absolute inset-x-[8%] bottom-6 top-1/3 rounded-[50%] bg-[radial-gradient(closest-side,rgba(124,66,250,.20),rgba(172,127,251,.08)_55%,transparent)] blur-2xl" />
        <DashboardSlot variant="wallet" className="relative" />
      </motion.div>
      <Rule />
    </section>
  )
}

const stats = [
  ['68 KB', 'whole on-chain program'],
  ['725 B', 'fast SHRINCS signature'],
  ['57k CU', 'compute per withdrawal'],
  ['4,096', 'fast signatures per wallet'],
  ['1 %', 'max fee, written into the program'],
] as const

export function Proof() {
  return (
    <section>
      <div className="px-5 py-9 text-center text-[16px] leading-6 text-soft">
        Open source, MIT, reproducible build checked by{' '}
        <a href={VERIFY_URL} target="_blank" rel="noreferrer" className="text-ink underline decoration-line underline-offset-4 hover:decoration-brand">OtterSec</a>
      </div>
      <Rule ticks={false} />
      <div className="grid grid-cols-2 md:grid-cols-5">
        {stats.map(([v, l], i) => (
          <div key={v} className={cn('group relative flex flex-col items-center justify-center gap-1 px-3 py-8 text-center', i > 0 && 'md:border-l md:border-line', i % 2 === 1 && 'border-l border-line md:border-l', i >= 2 && 'border-t border-line md:border-t-0', i === 4 && 'col-span-2 md:col-span-1')}>
            <span className="h-display text-[26px] leading-8 text-ink transition-colors duration-300 group-hover:text-brand">{v}</span>
            <span className="text-[13px] leading-5 text-muted-foreground">{l}</span>
          </div>
        ))}
      </div>
      <Rule />
    </section>
  )
}
