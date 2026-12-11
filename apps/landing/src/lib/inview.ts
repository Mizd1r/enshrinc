import { useEffect, useRef, useState } from 'react'

/* One IntersectionObserver for the whole page. Adds `.in` once, then unobserves.
   Elements with data-live keep toggling `.live` so looping CSS animations
   pause when they are off screen. */
let io: IntersectionObserver | null = null
function observer() {
  if (io || typeof window === 'undefined') return io
  io = new IntersectionObserver(
    entries => {
      for (const e of entries) {
        const el = e.target as HTMLElement
        if (el.dataset.live !== undefined) {
          el.classList.toggle('live', e.isIntersecting)
          if (e.isIntersecting) el.classList.add('in')
          continue
        }
        if (e.isIntersecting) { el.classList.add('in'); io!.unobserve(el) }
      }
    },
    { rootMargin: '0px 0px -10% 0px', threshold: 0.01 },
  )
  return io
}

export function useInViewOnce<T extends Element>() {
  const ref = useRef<T>(null)
  useEffect(() => {
    const el = ref.current, o = observer()
    if (!el || !o) return
    o.observe(el)
    return () => o.unobserve(el)
  }, [])
  return ref
}

/** Boolean version: true once the element has been on screen. */
export function useSeen<T extends Element>(margin = '0px 0px -10% 0px') {
  const ref = useRef<T>(null)
  const [seen, setSeen] = useState(false)
  useEffect(() => {
    const el = ref.current
    if (!el) return
    const o = new IntersectionObserver(([e]) => { if (e.isIntersecting) { setSeen(true); o.disconnect() } }, { rootMargin: margin })
    o.observe(el)
    return () => o.disconnect()
  }, [margin])
  return [ref, seen] as const
}
