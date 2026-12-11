import type { CSSProperties } from 'react'
import { cx } from '../../utils/cx'

export function Fluted({ ribs = 18, className }: { ribs?: number; className?: string }) {
  return (
    <div aria-hidden className={cx('fluted fluted-brand', className)} style={{ '--n': ribs } as CSSProperties}>
      {Array.from({ length: ribs }, (_, i) => <span key={i} style={{ '--i': i } as CSSProperties} />)}
    </div>
  )
}
