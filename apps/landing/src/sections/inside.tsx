import { Head, Reveal, Rule } from '@/components/frame'
import { DashboardSlot } from '@/components/dashboard-slot'
import { cn } from '@/lib/utils'

/* Real screens from the app (apps/dashboard), desktop and phone. */

function Phone({ name, alt }: { name: string; alt: string }) {
  return (
    <div className="mx-auto w-full max-w-[250px] rounded-[38px] bg-ink p-2 shadow-[0_30px_60px_-30px_rgba(48,5,157,.5)]">
      <img src={`/shots/${name}.webp`} width={780} height={1688} alt={alt} loading="lazy" decoding="async" className="block aspect-[390/844] h-auto w-full rounded-[30px]" />
    </div>
  )
}

function Caption({ title, text }: { title: string; text: string }) {
  return (
    <div className="border-t border-line px-6 pb-7 pt-5">
      <h3 className="text-[20px] leading-[26px] tracking-[-.1px] text-ink">{title}</h3>
      <p className="mt-2 max-w-[420px] text-[15px] leading-6 text-soft">{text}</p>
    </div>
  )
}

const desk = [
  { shot: 'keys', title: 'Session keys', text: 'Pick Safe or Degen, set limits, see what each key used today. Reveal a key only when you need it.' },
  { shot: 'security', title: 'Security', text: 'Who can do what, in one picture. Lock the key on this device or remove it in a tap.' },
]

export function Inside() {
  return (
    <section id="app">
      <div className="pb-16 pt-28 md:pb-[104px] md:pt-[168px]">
        <Head eyebrow="Inside the app" title="Every screen, on desktop and phone" lede="Memecoins get traded from a phone, so the terminal is built for it first. Here is the app as it ships." />
      </div>
      <Rule marks={[50]} />
      <div className="grid md:grid-cols-2">
        {desk.map((d, i) => (
          <div key={d.shot} className={cn('flex flex-col', i > 0 && 'border-t border-line md:border-l md:border-t-0')}>
            <Reveal kind="scale" delay={i * 0.1} className="bg-white p-4 md:p-6">
              <DashboardSlot shot={d.shot} alt={d.title} />
            </Reveal>
            <Caption title={d.title} text={d.text} />
          </div>
        ))}
      </div>
      <Rule marks={[25, 50]} />
      <div className="grid md:grid-cols-[1fr_1fr_2fr]">
        <div className="flex flex-col">
          <Reveal kind="up" className="flex flex-1 items-center bg-white px-6 py-8"><Phone name="home-m" alt="Wallet home on a phone" /></Reveal>
          <Caption title="Wallet on the go" text="Balance, assets and quick actions in your pocket." />
        </div>
        <div className="flex flex-col border-t border-line md:border-l md:border-t-0">
          <Reveal kind="up" delay={0.1} className="flex flex-1 items-center bg-white px-6 py-8"><Phone name="trade-m" alt="Trading terminal on a phone" /></Reveal>
          <Caption title="Terminal on a phone" text="The trade panel sits right under the token. One thumb, no signature per trade." />
        </div>
        <div className="flex flex-col border-t border-line md:border-l md:border-t-0">
          <Reveal kind="scale" delay={0.15} className="flex flex-1 items-center bg-white p-4 md:p-6"><DashboardSlot shot="history" alt="History of deposits, withdrawals, trades and key changes" /></Reveal>
          <Caption title="History" text="Every deposit, withdrawal, trade and key change, filtered by session key, each linked to its transaction." />
        </div>
      </div>
      <Rule full marks={[25, 50]} />
    </section>
  )
}
