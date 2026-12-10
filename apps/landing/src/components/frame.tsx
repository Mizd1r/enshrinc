import { motion, type HTMLMotionProps } from 'motion/react'
import type { ReactNode } from 'react'
import { cn } from '@/lib/utils'

/* Wyper frame: dotted gutters, an outer rail, an inner 1200px column with
   hairline sides, and "+" crosshairs wherever a hairline meets a rail. */

export function Page({ children }: { children: ReactNode }) {
  return (
    <div className="dots min-h-screen">
      <div className="relative mx-auto max-w-[1264px] border-x border-line bg-background">
        <div className="relative mx-3 border-x border-line md:mx-8">{children}</div>
      </div>
    </div>
  )
}

export function Cross({ className }: { className?: string }) {
  return (
    <span aria-hidden className={cn('pointer-events-none absolute z-10 size-[9px] -translate-x-1/2 -translate-y-1/2', className)}>
      <span className="absolute left-1/2 top-0 h-full w-px -translate-x-1/2 bg-ink" />
      <span className="absolute left-0 top-1/2 h-px w-full -translate-y-1/2 bg-ink" />
    </span>
  )
}

/** Full-width hairline across the inner column with crosshairs on both rails. */
export function Rule({ className, ticks = true }: { className?: string; ticks?: boolean }) {
  return (
    <div aria-hidden className={cn('relative h-px w-full bg-line', className)}>
      <Cross className="left-0 top-0" />
      <Cross className="left-full top-0" />
      {ticks && (
        <>
          <span className="absolute -left-3 top-0 hidden h-px w-1.5 -translate-y-px bg-ink md:-left-8 md:block" />
          <span className="absolute -right-3 top-0 hidden h-px w-1.5 -translate-y-px bg-ink md:-right-8 md:block" />
        </>
      )}
    </div>
  )
}

export function Reveal({ className, delay = 0, y = 18, children, ...rest }: HTMLMotionProps<'div'> & { delay?: number; y?: number }) {
  return (
    <motion.div
      initial={{ opacity: 0, y, filter: 'blur(6px)' }}
      whileInView={{ opacity: 1, y: 0, filter: 'blur(0px)' }}
      viewport={{ once: true, margin: '0px 0px -12% 0px' }}
      transition={{ duration: 0.7, delay, ease: [0.22, 1, 0.36, 1] }}
      className={className}
      {...rest}
    >
      {children}
    </motion.div>
  )
}

/** Section head: "// EYEBROW", display title, muted lede. */
export function Head({ eyebrow, title, lede, className }: { eyebrow: string; title: ReactNode; lede?: ReactNode; className?: string }) {
  return (
    <div className={cn('mx-auto flex max-w-[640px] flex-col items-center px-6 text-center', className)}>
      <Reveal><p className="eyebrow">// {eyebrow}</p></Reveal>
      <Reveal delay={0.06}>
        <h2 className="h-display mt-5 text-balance text-[32px] leading-[1.15] text-ink md:text-[40px]">{title}</h2>
      </Reveal>
      {lede && (
        <Reveal delay={0.12}>
          <p className="mt-4 text-pretty text-[16px] leading-6 text-soft">{lede}</p>
        </Reveal>
      )}
    </div>
  )
}

export const APP_URL = 'https://app.enshrinc.com'
export const DOCS_URL = 'https://github.com/Mizd1r/enshrinc/tree/main/docs/user'
export const GITHUB_URL = 'https://github.com/Mizd1r/enshrinc'
export const VERIFY_URL = 'https://verify.osec.io/status/HQgoVyoAXh8VRtiNAJ1Q6n6vP3EEL8eZTqrDsjbXYHGT'
export const EXPLORER_URL = 'https://explorer.solana.com/address/HQgoVyoAXh8VRtiNAJ1Q6n6vP3EEL8eZTqrDsjbXYHGT'
