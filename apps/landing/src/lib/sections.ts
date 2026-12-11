import { useEffect, useState } from 'react'

/* One list for header, mobile menu and footer, in page order. */
export const SECTIONS = [
  { id: 'features', label: 'Features' },
  { id: 'how', label: 'How it works' },
  { id: 'why', label: 'Why quantum-safe' },
  { id: 'signatures', label: 'Signatures' },
  { id: 'sessions', label: 'Session keys' },
  { id: 'security', label: 'Security' },
  { id: 'tiers', label: 'Tiers' },
  { id: 'faq', label: 'FAQ' },
] as const

const HEADER = 72

/** Smooth scroll that lands exactly under the sticky header, even if the
 *  page shifts while scrolling (fonts, reveals), then fixes the hash. */
export function goTo(id: string, e?: { preventDefault: () => void }) {
  const el = document.getElementById(id)
  if (!el) return
  e?.preventDefault()
  const target = () => el.getBoundingClientRect().top + window.scrollY - (id === 'top' ? 0 : HEADER)
  const reduce = matchMedia('(prefers-reduced-motion: reduce)').matches
  window.scrollTo({ top: target(), behavior: reduce ? 'auto' : 'smooth' })
  const settle = () => { if (Math.abs(window.scrollY - target()) > 2) window.scrollTo({ top: target(), behavior: 'auto' }) }
  if ('onscrollend' in window) window.addEventListener('scrollend', settle, { once: true })
  else setTimeout(settle, 900)
  history.replaceState(null, '', id === 'top' ? location.pathname : `#${id}`)
}

/** Which section is under the header right now. */
export function useActiveSection() {
  const [active, setActive] = useState<string | null>(null)
  useEffect(() => {
    const on = () => {
      let cur: string | null = null
      for (const s of SECTIONS) {
        const el = document.getElementById(s.id)
        if (el && el.getBoundingClientRect().top - HEADER - 8 <= 0) cur = s.id
      }
      setActive(cur)
    }
    on()
    window.addEventListener('scroll', on, { passive: true })
    return () => window.removeEventListener('scroll', on)
  }, [])
  return active
}

/** On first load with a hash (shared link), land on the section once layout settles. */
export function useInitialHash() {
  useEffect(() => {
    const id = decodeURIComponent(location.hash.slice(1))
    if (!id) return
    const t = setTimeout(() => goTo(id), 120)
    return () => clearTimeout(t)
  }, [])
}
