/*
 * UI micro-illustrations for the security and session-key sections.
 * Built on Tailark Pro illustration patterns (uptime, memory-usage, id-check,
 * visualization, fingerprint), rewritten for Enshrinc content and the
 * Wyper/Enshrinc palette.
 */
import { motion, useInView } from 'motion/react'
import { useEffect, useRef, useState } from 'react'
import { BadgeCheck, Ban, Clock3, FileCode2, Fingerprint, Lock, Pause, ShieldCheck } from 'lucide-react'
import { cn } from '@/lib/utils'
import { FingerprintIllustration } from './tailark/fingerprint'

const card = 'bg-illustration ring-border-illustration rounded-2xl border border-transparent shadow ring-1 shadow-black/6.5'

/* adapted from Tailark "memory-usage": leaf counter, burned on-chain before signing */
export function LeafCounter() {
  const ref = useRef<HTMLDivElement>(null)
  const inView = useInView(ref, { once: true })
  const [used, setUsed] = useState(9)
  useEffect(() => {
    if (!inView) return
    const t = setInterval(() => setUsed(u => (u >= 21 ? 9 : u + 1)), 1400)
    return () => clearInterval(t)
  }, [inView])
  return (
    <div ref={ref} aria-hidden className={cn(card, 'w-[290px] space-y-3 p-4')}>
      <div className="flex justify-between text-sm">
        <span className="text-muted-foreground">Fast signatures used</span>
        <span className="tabular-nums text-foreground">{used} / 4,096</span>
      </div>
      <div className="grid grid-cols-16 gap-[3px]">
        {Array.from({ length: 64 }).map((_, i) => (
          <span key={i} className={cn('aspect-square rounded-[2px] transition-colors duration-500', i < used ? 'bg-[#d4d4d4]' : i === used ? 'bg-brand iso-blink' : 'bg-foreground/[.06]')} />
        ))}
      </div>
      <div className="flex items-center gap-1.5 text-xs text-muted-foreground"><Lock className="size-3" /> leaf #{used + 1} reserved on-chain</div>
    </div>
  )
}

/* adapted from Tailark "uptime": withdrawals keep working through a pause */
export function PauseProof() {
  return (
    <div aria-hidden className="w-[290px] space-y-2">
      {[
        { label: 'Trading', state: 'Paused', bars: 'paused' as const },
        { label: 'Withdrawals', state: 'Always on', bars: 'on' as const },
      ].map(r => (
        <div key={r.label} className={cn(card, 'space-y-2.5 p-4', r.bars === 'paused' && 'opacity-70')}>
          <div className="flex items-center justify-between text-sm">
            <span className="flex items-center gap-1.5 text-muted-foreground">{r.bars === 'paused' && <Pause className="size-3" />}{r.label}</span>
            <span className={r.bars === 'on' ? 'text-brand' : 'text-foreground'}>{r.state}</span>
          </div>
          <div className="flex justify-between gap-px mask-x-from-70%">
            {Array.from({ length: 40 }).map((_, i) => (
              <div key={i} className={cn('h-6 w-0.5', r.bars === 'on' ? 'bg-brand' : i > 22 ? 'bg-[#d4d4d4]' : 'bg-foreground/70')} />
            ))}
          </div>
        </div>
      ))}
    </div>
  )
}

/* adapted from Tailark "visualization": the fee cap lives in the program */
export function FeeCap() {
  return (
    <div aria-hidden className="group relative w-[300px] mask-b-from-70% px-3 pt-5 before:absolute before:inset-x-6 before:top-2.5 before:bottom-0 before:rounded-2xl before:bg-card/75 before:ring-1 before:ring-border-illustration">
      <div className={cn(card, 'relative z-10 p-5 shadow-xl')}>
        <div className="font-medium text-foreground"><span className="bg-accent px-0.5 text-accent-foreground">Platform fee</span> per trade</div>
        <div className="mt-0.5 text-sm text-muted-foreground">MAX_FEE_BPS = 100, hard-coded</div>
        <div className="relative my-4 flex before:absolute before:inset-0 before:rounded-md before:border before:border-foreground/6.5">
          <div className="h-5 w-1/2 rounded-l-md bg-[#b79bfb]" />
          <div className="h-5 w-1/4 bg-brand transition-[width] duration-500 group-hover:w-[12%]" />
          <div className="h-5 w-1/4 rounded-r-md border bg-[linear-gradient(-45deg,var(--color-border-illustration)_25%,transparent_25%,transparent_50%,var(--color-border-illustration)_50%,var(--color-border-illustration)_75%,transparent_75%,transparent)] bg-size-[5px_5px] transition-[width] duration-500 group-hover:w-[38%]" />
        </div>
        <div className="flex gap-1 border-b border-dashed pb-3">
          <div className="w-3/4"><div className="text-xl font-medium text-foreground">0.5–1 %</div><div className="text-sm text-muted-foreground">by tier</div></div>
          <div className="w-1/4"><div className="text-xl font-medium text-foreground">1 %</div><div className="text-sm text-muted-foreground">ceiling</div></div>
        </div>
        <div className="mt-3 flex items-center gap-2 text-sm"><Ban className="size-3.5 text-muted-foreground" /> Admin can’t raise it</div>
      </div>
    </div>
  )
}

/* adapted from Tailark "id-check": verified build */
export function VerifiedBuild() {
  return (
    <div aria-hidden className="relative mx-auto w-fit before:absolute before:inset-x-2 before:top-2 before:-bottom-2 before:rounded-xl before:border before:border-foreground/5 before:bg-background before:opacity-50 before:shadow">
      <div className="border-border-illustration bg-illustration relative w-[270px] overflow-hidden rounded-xl border shadow-md shadow-black/6.5">
        <div className="grid grid-cols-[1fr_auto] gap-6 p-3">
          <div className="text-left text-sm">
            <div className="text-foreground">enshrinc.so</div>
            <div className="font-mono text-[11px] text-muted-foreground">fa64ca04…ed65c1</div>
          </div>
          <div className="grid size-9 place-items-center rounded-md border"><FileCode2 className="size-4" /></div>
        </div>
        <div className="flex items-center gap-1.5 border-t border-foreground/5 bg-linear-to-br from-[#9563ff] to-[#5e25e4] p-2 text-sm">
          <ShieldCheck className="size-4 text-white drop-shadow-sm" />
          <span className="text-white">Verified by OtterSec</span>
        </div>
      </div>
    </div>
  )
}

/* replay protection: each action signs program, vault, action, nonce, params */
export function NonceMessage() {
  const ref = useRef<HTMLDivElement>(null)
  const inView = useInView(ref, { once: true })
  const [n, setN] = useState(41)
  useEffect(() => {
    if (!inView) return
    const t = setInterval(() => setN(v => v + 1), 2200)
    return () => clearInterval(t)
  }, [inView])
  const parts = ['program_id', 'vault', 'action', 'nonce', 'params']
  return (
    <div ref={ref} aria-hidden className={cn(card, 'w-[300px] p-4')}>
      <div className="text-xs text-muted-foreground">Signed message · ctx “enshrinc:v1”</div>
      <div className="mt-3 flex flex-wrap items-center gap-1 font-mono text-[11px]">
        {parts.map((p, i) => (
          <span key={p} className="flex items-center gap-1">
            <span className={cn('rounded-md px-1.5 py-1 ring-1', p === 'nonce' ? 'bg-accent text-accent-foreground ring-[#d9c9ff]' : 'bg-foreground/[.04] text-foreground ring-foreground/10')}>
              {p === 'nonce' ? (
                <motion.span key={n} initial={{ opacity: 0, y: -6 }} animate={{ opacity: 1, y: 0 }} className="inline-block">nonce {n}</motion.span>
              ) : p}
            </span>
            {i < parts.length - 1 && <span className="text-muted-foreground">‖</span>}
          </span>
        ))}
      </div>
      <div className="mt-4 space-y-1.5 border-t border-dashed pt-3 text-xs">
        <div className="flex items-center justify-between"><span className="text-muted-foreground">signature with nonce {n - 1}</span><span className="text-foreground">rejected</span></div>
        <div className="flex items-center justify-between"><span className="text-muted-foreground">signature with nonce {n}</span><span className="text-brand">accepted</span></div>
      </div>
    </div>
  )
}

/* adapted from Tailark "fingerprint": the key is born in the browser */
export function BrowserKey() {
  return (
    <div aria-hidden className="relative flex flex-col items-center gap-4">
      <div className="scale-[1.6]"><FingerprintIllustration /></div>
      <div className={cn(card, 'mt-6 flex items-center gap-2 rounded-full px-3 py-1.5 text-xs text-muted-foreground')}>
        <Fingerprint className="size-3.5 text-brand" /> key derived locally · WASM
      </div>
    </div>
  )
}

/* session key: a fast key with hard limits, signed by SHRINCS */
export function SessionKeyCard() {
  const ref = useRef<HTMLDivElement>(null)
  const inView = useInView(ref, { once: true, margin: '-15%' })
  const rows = [
    { k: 'Per trade', v: '2 SOL', w: '28%' },
    { k: 'Daily cap', v: '6.4 / 10 SOL', w: '64%' },
    { k: 'Max slippage', v: '1.0 %', w: '20%' },
  ]
  return (
    <div ref={ref} aria-hidden className="relative w-full max-w-[420px]">
      {/* back plate */}
      <div className="absolute inset-x-6 -top-3 bottom-6 rounded-2xl bg-card/75 ring-1 ring-border-illustration" />
      <div className={cn(card, 'relative p-5 shadow-xl')}>
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-2.5">
            <span className="grid size-8 place-items-center rounded-lg bg-ink text-white"><svg viewBox="0 0 24 24" className="size-4" fill="none" stroke="currentColor" strokeWidth="1.8"><circle cx="8" cy="15" r="4" /><path d="M11 12l8-8M16 7l2 2M14 9l2 2" /></svg></span>
            <div>
              <div className="text-sm font-medium text-foreground">Session key</div>
              <div className="font-mono text-[11px] text-muted-foreground">7kQ2…9fVd · ed25519</div>
            </div>
          </div>
          <span className="flex items-center gap-1 rounded-md bg-accent px-2 py-0.5 text-[11px] text-accent-foreground"><BadgeCheck className="size-3" /> signed by SHRINCS</span>
        </div>

        <div className="mt-5 text-[11px] uppercase tracking-[.1px] text-muted-foreground">Routes</div>
        <div className="mt-2 flex gap-1.5">
          {['Jupiter', 'pump.fun', 'PumpSwap'].map((r, i) => (
            <motion.span key={r} initial={{ opacity: 0, y: 6 }} animate={inView ? { opacity: 1, y: 0 } : {}} transition={{ delay: 0.2 + i * 0.1 }}
              className="flex items-center gap-1.5 rounded-md px-2 py-1 text-xs text-foreground ring-1 ring-foreground/10">
              <span className="size-1.5 rounded-full bg-brand" />{r}
            </motion.span>
          ))}
        </div>

        <div className="mt-5 space-y-3.5">
          {rows.map((r, i) => (
            <div key={r.k}>
              <div className="flex justify-between text-sm"><span className="text-muted-foreground">{r.k}</span><span className="tabular-nums text-foreground">{r.v}</span></div>
              <div className="mt-1.5 h-1.5 overflow-hidden rounded-full bg-foreground/[.07]">
                <motion.div className="h-full rounded-full bg-linear-to-r from-ink to-brand" initial={{ width: 0 }} animate={inView ? { width: r.w } : {}} transition={{ duration: 1.1, delay: 0.35 + i * 0.12, ease: [0.22, 1, 0.36, 1] }} />
              </div>
            </div>
          ))}
        </div>

        <div className="mt-5 grid grid-cols-2 gap-2 border-t border-dashed pt-4 text-xs">
          <div className="flex items-center gap-1.5 text-muted-foreground"><Clock3 className="size-3.5" /> expires in 23 h</div>
          <div className="flex items-center justify-end gap-1.5 text-foreground"><Ban className="size-3.5 text-brand" /> cannot withdraw</div>
        </div>
      </div>
      {/* floating trade receipt */}
      <motion.div initial={{ opacity: 0, x: 16, y: 10 }} animate={inView ? { opacity: 1, x: 0, y: 0 } : {}} transition={{ delay: 0.9, duration: 0.6 }}
        className={cn(card, 'absolute -bottom-8 -right-3 flex items-center gap-2.5 px-3 py-2 text-xs md:-right-10')}>
        <span className="grid size-6 place-items-center rounded-full bg-accent text-accent-foreground">↺</span>
        <span><span className="block text-foreground">Swap filled, back to vault</span><span className="block text-muted-foreground">within limits · fee 0.5 %</span></span>
      </motion.div>
    </div>
  )
}
