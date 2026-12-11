import { Children, createElement, isValidElement, type CSSProperties, type ElementType, type ReactNode } from 'react'
import { cn } from '@/lib/utils'
import { useInViewOnce, useSeen } from '@/lib/inview'

/* Wyper frame: dotted gutters, an outer rail, an inner 1200px column with
   hairline sides, and bold "+" crosshairs wherever a hairline meets a rail. */

/* Wyper frame (measured on the original): dots only outside an outer rail that
   sits 88px from the viewport edges; between the outer rail and the centred
   1200px column the page is plain. Section breaks run rail to rail, inner
   rules stay inside the column. The outer frame is a size container so a rule
   can reach the outer rails with 100cqw. */
export function Page({ children }: { children: ReactNode }) {
  return (
    <div className="dots min-h-screen overflow-x-clip">
      <div className="frame relative mx-3 border-x border-line bg-background md:mx-[88px]">
        <div className="relative mx-auto max-w-[1200px] border-line md:border-x">{children}</div>
      </div>
    </div>
  )
}

export function Cross({ className, style }: { className?: string; style?: CSSProperties }) {
  return <span aria-hidden className={cn('cross', className)} style={style} />
}

/**
 * Hairline with crosshairs on the column rails (and on `marks`, % of the
 * column). `full` makes it a section break: the line runs to the outer rails
 * and gets crosses there too. On reveal the line draws out from the centre and
 * the crosses spin in.
 */
export function Rule({ className, marks = [], full = false }: { className?: string; marks?: number[]; full?: boolean }) {
  const ref = useInViewOnce<HTMLDivElement>()
  return (
    <div ref={ref} aria-hidden className={cn('rule relative z-20 h-px w-full', className)}>
      <span className={cn('rule-line absolute inset-y-0 bg-line', full ? 'rule-full' : 'inset-x-0')} />
      <Cross className="left-0 top-0" />
      <Cross className="left-full top-0" />
      {full && <Cross className="cross-out-l top-0 hidden md:block" />}
      {full && <Cross className="cross-out-r top-0 hidden md:block" />}
      {marks.map(m => <Cross key={m} className="top-0 hidden md:block" style={{ left: `${m}%` }} />)}
    </div>
  )
}

type RevealKind = 'up' | 'clip' | 'scale' | 'left' | 'right'

/** CSS-driven reveal (one shared IntersectionObserver, no JS animation loop). */
export function Reveal({ as = 'div', kind = 'up', delay = 0, className, style, children, ...rest }: { as?: ElementType; kind?: RevealKind; delay?: number; className?: string; style?: CSSProperties; children?: ReactNode } & Record<string, unknown>) {
  // state-driven so a parent re-render that changes className keeps `.in`
  const [ref, seen] = useSeen<HTMLElement>()
  return createElement(as, { ref, className: cn('rv', `rv-${kind}`, seen && 'in', className), style: { ...style, '--d': `${delay}s` } as CSSProperties, ...rest }, children)
}

/** Title that resolves word by word: rise, unblur, unskew. */
export function Words({ text, className, as = 'h2', delay = 0 }: { text: string; className?: string; as?: ElementType; delay?: number }) {
  const ref = useInViewOnce<HTMLElement>()
  const words = text.split(' ')
  return createElement(
    as,
    { ref, className: cn('words', className), 'aria-label': text, style: { '--d': `${delay}s` } as CSSProperties },
    words.map((w, i) => (
      <span key={i} aria-hidden className="word" style={{ '--i': i } as CSSProperties}>
        <span>{w}</span>
      </span>
    )).flatMap((el, i) => (i < words.length - 1 ? [el, ' '] : [el])),
  )
}

/** Stagger direct children: each gets --i for CSS delays. */
export function Stagger({ children }: { children: ReactNode }) {
  return <>{Children.map(children, (c, i) => (isValidElement(c) ? <span className="contents" style={{ '--i': i } as CSSProperties}>{c}</span> : c))}</>
}

/** Section head: "// EYEBROW", display title, muted lede. */
export function Head({ eyebrow, title, lede, className }: { eyebrow: string; title: string; lede?: ReactNode; className?: string }) {
  return (
    <div className={cn('mx-auto flex max-w-[640px] flex-col items-center px-6 text-center', className)}>
      <Reveal kind="up"><p className="eyebrow">// {eyebrow}</p></Reveal>
      <Words text={title} delay={0.05} className="h-display mt-5 text-balance text-[32px] leading-[1.15] text-ink md:text-[40px]" />
      {lede && (
        <Reveal kind="up" delay={0.25}>
          <p className="mt-4 text-pretty text-[16px] leading-6 text-soft">{lede}</p>
        </Reveal>
      )}
    </div>
  )
}

/** "Open app": /login opens the Privy window right away (a logged-in user lands on the dashboard). */
export const APP_URL = 'https://app.enshrinc.com/login'
export const X_URL = 'https://x.com/Enshrinc'
export const DOCS_URL = '/docs/'
export const GITHUB_URL = 'https://github.com/Mizd1r/enshrinc'
export const VERIFY_URL = 'https://verify.osec.io/status/HQgoVyoAXh8VRtiNAJ1Q6n6vP3EEL8eZTqrDsjbXYHGT'
export const EXPLORER_URL = 'https://explorer.solana.com/address/HQgoVyoAXh8VRtiNAJ1Q6n6vP3EEL8eZTqrDsjbXYHGT'
