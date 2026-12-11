import { Plus } from 'lucide-react'
import { Cross, Head, Reveal, Rule } from '@/components/frame'
import { SeedIllustration, VaultIllustration, VerifyIllustration } from '@/illustrations/iso/steps'
import { cn } from '@/lib/utils'

const steps = [
  { title: 'Write down 24 words', text: 'The app makes your SHRINCS key from them, right in the browser. Nobody else ever sees it.', Ill: SeedIllustration, pad: 'md:pt-10' },
  { title: 'Deposit to your vault', text: 'Send SOL or tokens from any wallet or exchange. They sit in a vault owned by the program.', Ill: VaultIllustration, pad: 'md:pt-[100px]' },
  { title: 'Withdraw with a signature', text: 'Your browser signs, the program verifies the signature on-chain and only then releases funds.', Ill: VerifyIllustration, pad: 'md:pt-[160px]' },
]

export function How() {
  return (
    <section id="how">
      <div className="pb-16 pt-28 md:pb-[104px] md:pt-[168px]">
        <Head eyebrow="How it works" title="From 24 words to a vault nobody else can open" lede="Three steps, all in the app. Network fees are paid for you, and there is no platform fee on deposits or withdrawals." />
      </div>
      <Rule marks={[33.333, 66.666]} />
      <div className="grid md:grid-cols-3">
        {steps.map((s, i) => (
          <div key={s.title} className={cn('relative flex flex-col', i > 0 && 'border-t border-line md:border-l md:border-t-0')}>
            <div className={cn('relative border-b border-line px-6 pb-6 pt-6', s.pad)}>
              <p className="eyebrow absolute left-6 top-6 flex items-center gap-2"><Plus className="size-3 stroke-[2.5]" /> Step {i + 1}</p>
              <Reveal kind="up" delay={0.15 + i * 0.12} className="mt-12 md:mt-6">
                <h3 className="text-[22px] leading-[28.6px] tracking-[-.1px] text-ink">{s.title}</h3>
                <p className="mt-3 max-w-[300px] text-[16px] leading-6 text-soft">{s.text}</p>
              </Reveal>
              <Cross className="left-0 top-full hidden md:block" />
              <Cross className="left-full top-full hidden md:block" />
            </div>
            <Reveal delay={0.1 + i * 0.1} className="flex flex-1 items-center justify-center px-6 py-10 md:min-h-[440px]">
              <s.Ill className="h-auto w-full max-w-[330px]" />
            </Reveal>
          </div>
        ))}
      </div>
      <Rule full marks={[33.333, 66.666]} />
    </section>
  )
}
