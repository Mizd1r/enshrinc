import type { CSSProperties } from 'react'
import { cn } from '@/lib/utils'
import { useInViewOnce } from '@/lib/inview'

/*
 * Fluted (ribbed) glass, as in the Wyper hero / pricing card.
 * Every rib shows a slightly shifted slice of the same light, plus its own
 * highlight edge, so the light looks refracted. The light drifts slowly while
 * the block is on screen (animation pauses off screen).
 */
export function Fluted({ tone = 'violet', ribs = 22, className }: { tone?: 'violet' | 'dark' | 'cta' | 'foot'; ribs?: number; className?: string }) {
  const ref = useInViewOnce<HTMLDivElement>()
  return (
    <div ref={ref} data-live aria-hidden className={cn('fluted absolute inset-0', `fluted-${tone}`, className)} style={{ '--n': ribs } as CSSProperties}>
      {Array.from({ length: ribs }, (_, i) => <span key={i} style={{ '--i': i } as CSSProperties} />)}
    </div>
  )
}
