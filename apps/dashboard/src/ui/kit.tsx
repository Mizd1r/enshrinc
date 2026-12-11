/* Building blocks that carry the reference dashboard's design code:
   grey tray cards holding white tiles, pill deltas, round icon chips,
   sparkline columns. Everything else comes from BoardUI. */
import { useState, type ComponentType, type ReactNode } from 'react'
import { RiArrowDownSFill, RiArrowUpSFill, RiCheckLine, RiFileCopyLine } from '@remixicon/react'
import { cx } from '@/utils/cx'
import { toast } from '@/components/base/toast/toast'
import type { Token } from '@/src/lib/store'
import { TOKENS } from '@/src/lib/store'
import { pct } from '@/src/lib/format'

type Icon = ComponentType<{ className?: string }>

export function Tray({ className, children, as: As = 'section' }: { className?: string; children: ReactNode; as?: 'section' | 'div' }) {
  return <As className={cx('rounded-[28px] bg-app-tray p-4 sm:p-5', className)}>{children}</As>
}

export function Tile({ className, children, onClick }: { className?: string; children: ReactNode; onClick?: () => void }) {
  const C = onClick ? 'button' : 'div'
  return (
    <C onClick={onClick} className={cx('rounded-[20px] bg-app-tile text-left', onClick && 'outline-none transition-colors duration-150 hover:bg-background-primary-hover focus-visible:ring-2 focus-visible:ring-border-focus-ring', className)}>
      {children}
    </C>
  )
}

export function TrayHead({ title, sub, right, className }: { title: ReactNode; sub?: ReactNode; right?: ReactNode; className?: string }) {
  return (
    <div className={cx('mb-4 flex items-start justify-between gap-3', className)}>
      <div className="min-w-0">
        <h2 className="text-title-2-regular text-text-primary sm:text-[22px] sm:leading-7">{title}</h2>
        {sub && <p className="mt-1 text-body-regular text-text-secondary">{sub}</p>}
      </div>
      {right && <div className="flex shrink-0 items-center gap-2">{right}</div>}
    </div>
  )
}

/** Soft pill with the change, as in the reference KPI row. */
export function Delta({ v, solid = true, className }: { v: number; solid?: boolean; className?: string }) {
  const up = v >= 0
  return (
    <span className={cx('num inline-flex items-center gap-0.5 rounded-md px-1.5 py-0.5 text-caption-1-medium', up ? 'text-up' : 'text-down', solid && (up ? 'bg-up-soft' : 'bg-down-soft'), className)}>
      {pct(v)}
    </span>
  )
}

/** Small triangle + % as on the asset tiles. */
export function Tri({ v, className }: { v: number; className?: string }) {
  const up = v >= 0
  const I = up ? RiArrowUpSFill : RiArrowDownSFill
  return (
    <span className={cx('num inline-flex items-center text-caption-1-medium', up ? 'text-up' : 'text-down', className)}>
      <I className="-mr-0.5 size-4" />{pct(v).replace('+', '+')}
    </span>
  )
}

export function TokenIcon({ sym, size = 40, className }: { sym: string; size?: number; className?: string }) {
  const t = TOKENS.find(x => x.sym === sym) as Token | undefined
  const color = t?.color ?? '#7c42fa'
  if (t?.icon) return <img src={t.icon} alt="" width={size} height={size} className={cx('shrink-0 rounded-full bg-white object-cover', className)} style={{ width: size, height: size }} />
  return (
    <span aria-hidden className={cx('grid shrink-0 place-items-center rounded-full text-white', className)}
      style={{ width: size, height: size, background: `radial-gradient(120% 120% at 30% 20%, ${color}cc, ${color})`, fontSize: size * 0.36, fontWeight: 600 }}>
      {sym.slice(0, 1)}
    </span>
  )
}

export function IconChip({ icon: I, className, tone = 'plain' }: { icon: Icon; className?: string; tone?: 'plain' | 'accent' | 'dark' }) {
  return (
    <span className={cx('grid size-10 shrink-0 place-items-center rounded-full',
      tone === 'plain' && 'bg-app-tray text-foreground-icon-primary', tone === 'accent' && 'bg-accent-100 text-accent-700', tone === 'dark' && 'bg-app-ink text-app-panel', className)}>
      <I className="size-5" />
    </span>
  )
}

export function Spark({ data, up, className, w = 150, h = 44 }: { data: number[]; up?: boolean; className?: string; w?: number; h?: number }) {
  const min = Math.min(...data), max = Math.max(...data)
  const pts = data.map((v, i) => `${(i / (data.length - 1)) * w},${h - 3 - ((v - min) / (max - min || 1)) * (h - 6)}`).join(' ')
  const isUp = up ?? data[data.length - 1] >= data[0]
  return (
    <svg viewBox={`0 0 ${w} ${h}`} className={cx('h-11 w-[150px]', className)} aria-hidden preserveAspectRatio="none">
      <polyline points={pts} fill="none" stroke={isUp ? 'var(--app-up)' : 'var(--app-down)'} strokeWidth="1.6" strokeLinejoin="round" strokeLinecap="round" vectorEffect="non-scaling-stroke" />
    </svg>
  )
}

export function CopyText({ value, label, className }: { value: string; label?: ReactNode; className?: string }) {
  const [done, setDone] = useState(false)
  return (
    <button
      onClick={() => { navigator.clipboard?.writeText(value).catch(() => {}); setDone(true); toast.success('Copied', { description: 'Address copied to clipboard.' }); setTimeout(() => setDone(false), 1400) }}
      className={cx('inline-flex items-center gap-1.5 rounded-full text-body-medium text-text-secondary outline-none transition-colors duration-150 hover:text-text-primary focus-visible:ring-2 focus-visible:ring-border-focus-ring', className)}>
      {label ?? value}
      {done ? <RiCheckLine className="size-4 text-up" /> : <RiFileCopyLine className="size-4" />}
    </button>
  )
}

/** "secured by SHRINCS" badge. */
export function Shield({ className, dark }: { className?: string; dark?: boolean }) {
  return (
    <span className={cx('inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-caption-1-semibold', dark ? 'bg-white/10 text-white' : 'bg-accent-100 text-accent-700', className)}>
      <svg viewBox="-37 -32 74 64" className="size-3.5" aria-hidden><g fill="currentColor"><ellipse cx="0" cy="-17.5" rx="19.9" ry="14.5" /><ellipse cx="0" cy="17.5" rx="19.9" ry="14.5" /><ellipse cx="-30.4" cy="0" rx="6.65" ry="15.3" /><ellipse cx="30.4" cy="0" rx="6.65" ry="15.3" /></g></svg>
      secured by SHRINCS
    </span>
  )
}

export function Empty({ icon: I, title, text, action }: { icon: Icon; title: string; text?: string; action?: ReactNode }) {
  return (
    <div className="flex flex-col items-center justify-center gap-3 px-6 py-12 text-center">
      <span className="grid size-12 place-items-center rounded-2xl bg-app-tile text-foreground-icon-tertiary shadow-xs"><I className="size-6" /></span>
      <div>
        <p className="text-headline-medium text-text-primary">{title}</p>
        {text && <p className="mx-auto mt-1 max-w-sm text-body-regular text-text-secondary">{text}</p>}
      </div>
      {action}
    </div>
  )
}

/** Labelled value row used in reviews and details. */
export function Row({ k, v, className }: { k: ReactNode; v: ReactNode; className?: string }) {
  return (
    <div className={cx('flex items-center justify-between gap-4 py-2.5 text-body-regular', className)}>
      <span className="text-text-secondary">{k}</span>
      <span className="num min-w-0 truncate text-right text-text-primary">{v}</span>
    </div>
  )
}

export function Mark({ className }: { className?: string }) {
  return (
    <svg viewBox="-37.03 -32.03 74.06 64.06" className={className} aria-hidden>
      <g fill="currentColor"><ellipse cx="0" cy="-17.53" rx="19.89" ry="14.5" /><ellipse cx="0" cy="17.53" rx="19.89" ry="14.5" /><ellipse cx="-30.38" cy="0" rx="6.65" ry="15.28" /><ellipse cx="30.38" cy="0" rx="6.65" ry="15.28" /></g>
    </svg>
  )
}
