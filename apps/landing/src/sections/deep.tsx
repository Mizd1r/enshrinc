import { Check, Plus } from 'lucide-react'
import type { ReactNode } from 'react'
import { APP_URL, Cross, Head, Reveal, Rule, Words } from '@/components/frame'
import { HypertreeIllustration, MerkleIllustration } from '@/illustrations/iso/trees'
import { BrowserKey, FeeCap, LeafCounter, NonceMessage, PauseProof, SessionKeyCard, VerifiedBuild } from '@/illustrations/ui'
import { cn } from '@/lib/utils'

/* ── NEW 1: two signature paths, big isometric drawings ───────────────────── */

const paths = [
  {
    tag: 'Stateful', title: 'Fast path for every day',
    text: 'One-time WOTS+C signatures in a Merkle tree of 4,096 leaves. Each leaf signs exactly one message and is burned on-chain before your browser signs.',
    Ill: MerkleIllustration, specs: [['725 B', 'signature'], ['57k', 'compute units'], ['4,096', 'uses']],
  },
  {
    tag: 'Stateless', title: 'Fallback that works forever',
    text: 'A SPHINCS+-style hypertree of five XMSS layers over FORS. Bigger and slower, but it never runs out and needs no state at all.',
    Ill: HypertreeIllustration, specs: [['5,777 B', 'signature'], ['276–335k', 'compute units'], ['∞', 'uses']],
  },
]

export function SignaturePaths() {
  return (
    <section id="signatures">
      <div className="pb-16 pt-28 md:pb-[104px] md:pt-[168px]">
        <Head eyebrow="Signature paths" title="Two ways to sign, one 48-byte key" lede="Both paths hang off the same SHRINCS public key. Use the fast one 4,096 times, then keep going on the stateless one for as long as you like." />
      </div>
      <Rule marks={[50]} />
      <div className="grid md:grid-cols-2">
        {paths.map((p, i) => (
          <div key={p.tag} className={cn('flex flex-col', i > 0 && 'border-t border-line md:border-l md:border-t-0')}>
            <div className="relative flex h-[340px] items-center justify-center overflow-hidden bg-white md:h-[420px]">
              <div aria-hidden className="absolute inset-0 bg-[linear-gradient(to_right,rgba(10,10,10,.045)_1px,transparent_1px),linear-gradient(to_bottom,rgba(10,10,10,.045)_1px,transparent_1px)] bg-[size:32px_32px] [mask-image:radial-gradient(60%_60%_at_50%_50%,#000,transparent)]" />
              <p className="eyebrow absolute left-6 top-6 flex items-center gap-2"><Plus className="size-3 stroke-[2.5]" /> {p.tag}</p>
              <Reveal kind="scale" className="relative w-[78%] max-w-[380px]"><p.Ill className="h-auto w-full" /></Reveal>
            </div>
            <div className="relative border-t border-line px-6 pb-8 pt-7">
              <Cross className="left-0 top-0 hidden md:block" /><Cross className="left-full top-0 hidden md:block" />
              <h3 className="text-[22px] leading-[28.6px] tracking-[-.1px] text-ink">{p.title}</h3>
              <p className="mt-3 max-w-[460px] text-[16px] leading-6 text-soft">{p.text}</p>
            </div>
            <div className="grid grid-cols-3 border-t border-line">
              {p.specs.map(([v, l], k) => (
                <div key={l} className={cn("px-4 py-5 sm:px-6", k > 0 && "border-l border-line")}>
                  <div className="h-display whitespace-nowrap text-[17px] leading-7 text-ink sm:text-[22px]">{v}</div>
                  <div className="mt-0.5 text-[13px] text-muted-foreground">{l}</div>
                </div>
              ))}
            </div>
          </div>
        ))}
      </div>
      <Rule full />
    </section>
  )
}

/* ── NEW 2: session keys, text + large UI illustration ────────────────────── */

const rules = [
  'Allowed tokens, up to 8 mints, or any token',
  'Allowed routes: Jupiter, pump.fun, PumpSwap',
  'Per-trade and daily caps in SOL',
  'Max slippage, checked against on-chain reserves',
  'Expiry, and you can revoke it any time',
]

export function SessionKeys() {
  return (
    <section id="sessions">
      <div className="grid md:grid-cols-[1fr_1.15fr]">
        <div className="flex flex-col justify-center px-6 py-20 md:px-10 md:py-[120px]">
          <Reveal kind="up"><p className="eyebrow">// Session keys</p></Reveal>
          <Words text="Trade in one click. Withdraw only with SHRINCS." delay={0.05} className="h-display mt-5 max-w-[440px] text-balance text-[32px] leading-[1.15] text-ink md:text-[40px]" />
          <Reveal kind="up" delay={0.3}><p className="mt-4 max-w-[440px] text-[16px] leading-6 text-soft">Sign a fast ed25519 session key once with your quantum-safe key. The program checks its rules on every swap, and everything it buys goes back into your vault.</p></Reveal>
          <ul className="mt-8 space-y-3">
            {rules.map((r, i) => (
              <Reveal kind="left" key={r} delay={0.35 + i * 0.07}>
                <li className="flex items-start gap-3 text-[15px] leading-6 text-ink"><Check className="mt-1 size-4 shrink-0 text-brand" />{r}</li>
              </Reveal>
            ))}
          </ul>
          <Reveal kind="up" delay={0.75}><a href={APP_URL} className="btn btn-dark mt-10 w-fit">Create a session key</a></Reveal>
        </div>
        <div className="relative flex items-center justify-center overflow-hidden border-t border-line bg-white px-8 pb-24 pt-16 md:border-l md:border-t-0 md:px-14">
          <div aria-hidden className="dots absolute inset-0 opacity-60 [mask-image:radial-gradient(70%_70%_at_50%_50%,#000,transparent)]" />
          <div aria-hidden className="pointer-events-none absolute inset-x-0 bottom-0 h-1/2 bg-[radial-gradient(60%_90%_at_50%_100%,rgba(124,66,250,.16),transparent_70%)]" />
          <Reveal kind="right" delay={0.2} className="relative w-full max-w-[420px]"><SessionKeyCard /></Reveal>
        </div>
      </div>
      <Rule full />
    </section>
  )
}

/* ── NEW 3: security model bento, one illustration per guarantee ─────────── */

function Cell({ title, text, children, className }: { title: string; text: string; children: ReactNode; className?: string }) {
  return (
    <div className={cn('group relative flex flex-col', className)}>
      <div className="relative flex h-[280px] items-center justify-center overflow-hidden bg-white px-6">
        <div aria-hidden className="absolute inset-0 bg-[radial-gradient(rgba(10,10,10,.08)_1px,transparent_1px)] bg-[size:14px_14px] opacity-0 transition-opacity duration-500 [mask-image:radial-gradient(55%_55%_at_50%_50%,#000,transparent)] group-hover:opacity-100" />
        <Reveal kind="up" delay={0.1} className="relative">{children}</Reveal>
      </div>
      <div className="border-t border-line px-6 pb-8 pt-6">
        <h3 className="text-[20px] leading-[26px] tracking-[-.1px] text-ink">{title}</h3>
        <p className="mt-2.5 max-w-[340px] text-[15px] leading-6 text-soft">{text}</p>
      </div>
    </div>
  )
}

export function Security() {
  return (
    <section id="security">
      <div className="pb-16 pt-28 md:pb-[104px] md:pt-[168px]">
        <Head eyebrow="Security model" title="Every spend path is checked on-chain" lede="No server, admin or relayer stands between you and your funds. These are rules in the program, not promises in a policy." />
      </div>
      <Rule marks={[33.333, 66.666]} />
      <div className="grid md:grid-cols-3">
        <Cell title="Key made in your browser" text="24 words become your SHRINCS key locally, in WebAssembly. Enshrinc never sees it and can’t recover it.">
          <BrowserKey />
        </Cell>
        <Cell className="border-t border-line md:border-l md:border-t-0" title="One leaf, one signature" text="Each fast signature uses a fresh leaf. The program burns it before you sign, so two devices can never reuse one.">
          <LeafCounter />
        </Cell>
        <Cell className="border-t border-line md:border-l md:border-t-0" title="Old signatures are dead" text="Every signature covers the program, your vault, the action and a nonce that goes up after each use. Replays fail.">
          <NonceMessage />
        </Cell>
      </div>
      <Rule marks={[33.333, 66.666]} />
      <div className="grid md:grid-cols-3">
        <Cell title="Pause never blocks withdrawals" text="The admin can pause trading and new vaults. Withdrawals don’t read the config at all, so they keep working.">
          <PauseProof />
        </Cell>
        <Cell className="border-t border-line md:border-l md:border-t-0" title="Fee capped in code" text="The platform fee is 0.5–1 % per trade, depending on your tier, and can never go above 1 %. Deposits and withdrawals are free.">
          <FeeCap />
        </Cell>
        <Cell className="border-t border-line md:border-l md:border-t-0" title="What runs is what you read" text="The mainnet program is a reproducible build of the open repository. Rebuild it and the executable hash matches.">
          <VerifiedBuild />
        </Cell>
      </div>
      <Rule full />
    </section>
  )
}
