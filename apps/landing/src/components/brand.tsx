import { cn } from '@/lib/utils'

/** Enshrinc mark: four ellipses (from brand/03-logo). */
export function Mark({ className, fill = 'currentColor' }: { className?: string; fill?: string }) {
  return (
    <svg viewBox="-37.03 -32.03 74.06 64.06" className={className} aria-hidden>
      <g fill={fill}>
        <ellipse cx="0" cy="-17.53" rx="19.89" ry="14.5" />
        <ellipse cx="0" cy="17.53" rx="19.89" ry="14.5" />
        <ellipse cx="-30.38" cy="0" rx="6.65" ry="15.28" />
        <ellipse cx="30.38" cy="0" rx="6.65" ry="15.28" />
      </g>
    </svg>
  )
}

export function Logo({ className, tone = 'black' }: { className?: string; tone?: 'black' | 'white' | 'violet' }) {
  return <img src={`/logo/enshrinc-logo-${tone}.svg`} alt="Enshrinc" className={cn('h-[18px] w-auto', className)} width={123} height={18} />
}
