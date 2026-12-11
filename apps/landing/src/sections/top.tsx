import { useEffect, useRef, useState } from 'react'
import { ArrowUpRight, Menu, X } from 'lucide-react'
import { Logo } from '@/components/brand'
import { DashboardSlot } from '@/components/dashboard-slot'
import { APP_URL, DOCS_URL, Reveal, Rule, VERIFY_URL, Words, X_URL } from '@/components/frame'
import { Fluted } from '@/components/glass'
import { cn } from '@/lib/utils'
import { SECTIONS, goTo, useActiveSection, useInitialHash } from '@/lib/sections'

export function Nav() {
  const [scrolled, setScrolled] = useState(false)
  const [open, setOpen] = useState(false)
  const active = useActiveSection()
  useInitialHash()
  useEffect(() => {
    const on = () => setScrolled(window.scrollY > 8)
    on(); window.addEventListener('scroll', on, { passive: true })
    return () => window.removeEventListener('scroll', on)
  }, [])
  return (
    <header className={cn('sticky top-0 z-50 border-b transition-colors duration-300', scrolled || open ? 'border-line bg-background/90 backdrop-blur-md' : 'border-transparent bg-background')}>
      <div className="flex h-[62px] items-center justify-between gap-4 px-5 md:px-6">
        <a href="#top" onClick={e => goTo('top', e)} aria-label="Enshrinc home"><Logo /></a>
        <nav aria-label="Sections" className="hidden items-center gap-[18px] xl:flex">
          {SECTIONS.map(s => (
            <a key={s.id} href={`#${s.id}`} onClick={e => goTo(s.id, e)} aria-current={active === s.id ? 'location' : undefined}
              className={cn('relative whitespace-nowrap text-[14px] leading-[21px] transition-colors hover:text-ink', active === s.id ? 'text-ink' : 'text-soft')}>
              {s.label}
              <span className={cn('absolute -bottom-[21px] left-0 h-[2px] w-full origin-left bg-brand transition-transform duration-300', active === s.id ? 'scale-x-100' : 'scale-x-0')} />
            </a>
          ))}
        </nav>
        <div className="flex items-center gap-3">
          <a href={X_URL} target="_blank" rel="noreferrer" aria-label="Enshrinc on X" title="Enshrinc on X" className="btn btn-light btn-sm w-9 px-0"><svg viewBox="0 0 24 24" className="size-4" fill="currentColor" aria-hidden><path d="M18.244 2.25h3.308l-7.227 8.26 8.502 11.24H16.17l-5.214-6.817L4.99 21.75H1.68l7.73-8.835L1.254 2.25H8.08l4.713 6.231zm-1.161 17.52h1.833L7.084 4.126H5.117z" /></svg></a>
          <a href={APP_URL} className="btn btn-primary btn-sm hidden sm:inline-flex">Open app</a>
          <button className="grid size-9 place-items-center rounded-md xl:hidden" aria-label="Menu" aria-expanded={open} onClick={() => setOpen(o => !o)}>
            {open ? <X className="size-5" /> : <Menu className="size-5" />}
          </button>
        </div>
      </div>
      {open && (
        <nav aria-label="Sections" className="max-h-[calc(100dvh-62px)] overflow-y-auto border-t border-line px-5 pb-5 xl:hidden">
          {SECTIONS.map(s => (
            <a key={s.id} href={`#${s.id}`} onClick={e => { setOpen(false); goTo(s.id, e) }}
              className={cn('flex items-center justify-between border-b border-line py-3.5 text-[15px]', active === s.id ? 'text-brand' : 'text-ink')}>
              {s.label}{active === s.id && <span className="size-1.5 rounded-full bg-brand" />}
            </a>
          ))}
          <div className="mt-4 grid grid-cols-2 gap-2">
            <a href={DOCS_URL} target="_blank" rel="noreferrer" className="btn btn-light">User guide</a>
            <a href={APP_URL} className="btn btn-primary">Open app</a>
          </div>
        </nav>
      )}
    </header>
  )
}

export function Hero() {
  return (
    <section id="top" className="relative">
      <div className="relative overflow-hidden">
      {/* fluted violet glass rising behind the device (Wyper hero) */}
      <Fluted tone="violet" ribs={24} className="top-auto h-[44%] md:h-[62%]" />
      <div className="relative mx-auto flex max-w-[920px] flex-col items-center px-5 pt-20 text-center md:pt-[72px]">
        <Reveal as="a" kind="up" href={VERIFY_URL} target="_blank" rel="noreferrer"
          className="group inline-flex items-center gap-2 rounded-full bg-background px-3.5 py-1 text-[12px] leading-[18px] tracking-[.1px] text-soft shadow-[0_0_0_1px_#e5e5e5] transition-shadow hover:shadow-[0_0_0_1px_#c6b2ff]">
          <span className="relative flex size-1.5"><span className="absolute inline-flex size-full animate-ping rounded-full bg-brand opacity-60" /><span className="relative inline-flex size-1.5 rounded-full bg-brand" /></span>
          Live on Solana mainnet · verified build
          <ArrowUpRight className="size-3 opacity-50 transition-transform group-hover:-translate-y-px group-hover:translate-x-px" />
        </Reveal>
        <Words as="h1" text="A Solana wallet a quantum computer can't open" delay={0.08} className="h-display mt-5 text-balance text-[40px] leading-[1.04] text-ink sm:text-[50px] md:text-[60px]" />
        <Reveal kind="up" delay={0.45}>
          <p className="mt-5 max-w-[520px] text-pretty text-[16px] leading-6 text-soft md:text-[17px] md:leading-[26px]">
            Your SOL moves only with a post-quantum SHRINCS signature. The key is made from 24 words in your browser, and the on-chain program checks every withdrawal.
          </p>
        </Reveal>
        <Reveal kind="up" delay={0.55} className="mt-8 flex flex-wrap items-center justify-center gap-3">
          <a href={APP_URL} className="btn btn-primary">Open app</a>
          <a href={DOCS_URL} className="btn btn-light">Read the guide</a>
        </Reveal>
      </div>
      <Reveal kind="scale" delay={0.5} className="relative mx-auto mt-14 max-w-[960px] px-4 pb-16 md:mt-[52px] md:pb-[88px]">
        <DashboardSlot shot="home" eager alt="Enshrinc wallet dashboard: balance, assets, allocation, activity and positions" className="relative shadow-[0_30px_80px_-30px_rgba(48,5,157,.45)]" />
      </Reveal>
      </div>
      <Rule full />
    </section>
  )
}

const stats = [
  { n: 68, f: (v: number) => `${v} KB`, l: 'whole on-chain program' },
  { n: 725, f: (v: number) => `${v} B`, l: 'fast SHRINCS signature' },
  { n: 57, f: (v: number) => `${v}k CU`, l: 'compute per withdrawal' },
  { n: 4096, f: (v: number) => v.toLocaleString('en-US'), l: 'fast signatures per wallet' },
  { n: 1, f: (v: number) => `${v} %`, l: 'max fee, written into the program' },
]

/** Counts up once, when the number scrolls into view. */
function CountUp({ to, format }: { to: number; format: (v: number) => string }) {
  const ref = useRef<HTMLSpanElement>(null)
  const [v, setV] = useState(to)
  useEffect(() => {
    const el = ref.current
    if (!el || matchMedia('(prefers-reduced-motion: reduce)').matches) return
    setV(0)
    const io = new IntersectionObserver(([e]) => {
      if (!e.isIntersecting) return
      io.disconnect()
      const t0 = performance.now(), dur = 1400
      const tick = (t: number) => {
        const k = Math.min(1, (t - t0) / dur)
        setV(Math.round(to * (1 - Math.pow(1 - k, 4))))
        if (k < 1) requestAnimationFrame(tick)
      }
      requestAnimationFrame(tick)
    })
    io.observe(el)
    return () => io.disconnect()
  }, [to])
  return <span ref={ref} className="tabular-nums">{format(v)}</span>
}

export function Proof() {
  return (
    <section>
      <Reveal kind="up" className="px-5 py-9 text-center text-[16px] leading-6 text-soft">
        Open source, MIT, reproducible build checked by{' '}
        <a href={VERIFY_URL} target="_blank" rel="noreferrer" className="text-ink underline decoration-line underline-offset-4 hover:decoration-brand">OtterSec</a>
      </Reveal>
      <Rule marks={[20, 40, 60, 80]} />
      <div className="grid grid-cols-2 md:grid-cols-5">
        {stats.map((s, i) => (
          <Reveal key={s.l} kind="clip" delay={i * 0.08} className={cn('group relative flex flex-col items-center justify-center gap-1 px-3 py-8 text-center', i > 0 && 'md:border-l md:border-line', i % 2 === 1 && 'border-l border-line md:border-l', i >= 2 && 'border-t border-line md:border-t-0', i === 4 && 'col-span-2 md:col-span-1')}>
            <span className="h-display text-[26px] leading-8 text-ink transition-colors duration-300 group-hover:text-brand"><CountUp to={s.n} format={s.f} /></span>
            <span className="text-[13px] leading-5 text-muted-foreground">{s.l}</span>
          </Reveal>
        ))}
      </div>
      <Rule full marks={[20, 40, 60, 80]} />
    </section>
  )
}
