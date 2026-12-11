/* Tier (spec 5.9): current tier, tier table (data, not hard-coded copy),
   buy $ENSHRINC with the Privy wallet, beta state. */
import { useState } from 'react'
import { RiCheckLine, RiExternalLinkLine, RiRocket2Line, RiStarSmileLine, RiSubtractLine, RiWallet3Line } from '@remixicon/react'
import { cx } from '@/utils/cx'
import { Button } from '@/components/base/buttons/button'
import { Input } from '@/components/base/input/input'
import { Meter } from '@/components/base/meter/meter'
import { toast } from '@/components/base/toast/toast'
import { TIERS, useStore } from '@/src/lib/store'
import { Row, Tray } from '@/src/ui/kit'
import { PageHead } from './trade'

const ROWS: { label: string; get: (t: (typeof TIERS)[number]) => string | boolean; note?: string }[] = [
  { label: 'Enshrinc wallet, SHRINCS withdrawals', get: () => true },
  { label: 'Active session keys', get: t => String(t.keys) },
  { label: 'Platform fee per trade', get: t => t.fee },
  { label: 'Lend your bag', get: t => t.lend, note: 'when it ships' },
  { label: 'Stealth', get: t => t.stealth, note: 'when it ships' },
]

export default function Tier() {
  const { demo, set } = useStore()
  const [sol, setSol] = useState('1')
  const [quote, setQuote] = useState<number | null>(null)
  const [busy, setBusy] = useState(false)
  const tier = demo.beta ? 'Free' : demo.tier
  const held = tier === 'Pro' ? 2310 : tier === 'Holder' ? 640 : 40
  const next = tier === 'Free' ? 200 : tier === 'Holder' ? 2000 : null
  return (
    <div className="screen-in">
      <PageHead title="Tier" sub="Your tier is set by the $ENSHRINC on your Privy login wallet. It changes fees and key limits." />
      <div className="rounded-t-[36px] bg-app-panel px-3 pb-6 pt-3 sm:px-4 sm:pt-4 lg:rounded-[36px]">
        <div className="grid gap-4 lg:grid-cols-[420px_1fr]">
          <div className="flex flex-col gap-4">
            <Tray>
              <div className="rounded-[22px] bg-app-tile p-5">
                <div className="flex items-center justify-between">
                  <span className="grid size-12 place-items-center rounded-full bg-accent-100 text-accent-700"><RiStarSmileLine className="size-6" /></span>
                  <span className="rounded-full bg-app-tray px-3 py-1 text-caption-1-medium text-text-secondary">Current tier</span>
                </div>
                <p className="mt-6 text-headline-regular text-text-secondary">Your tier</p>
                <p className="font-display mt-1 text-[44px] font-semibold leading-[52px] text-text-primary">{tier}</p>
                {!demo.beta && (
                  <div className="mt-4">
                    <div className="mb-1.5 flex justify-between text-body-regular"><span className="text-text-secondary">$ENSHRINC held</span><span className="num text-text-primary">${held.toLocaleString()}{next && <span className="text-text-tertiary"> / ${next.toLocaleString()} for {tier === 'Free' ? 'Holder' : 'Pro'}</span>}</span></div>
                    <Meter aria-label="Progress to next tier" value={next ? Math.min(100, (held / next) * 100) : 100} />
                  </div>
                )}
              </div>
            </Tray>
            <Tray>
              {demo.beta ? (
                <div className="flex flex-col items-center gap-3 rounded-[22px] bg-app-tile px-6 py-10 text-center">
                  <span className="grid size-14 place-items-center rounded-full bg-accent-100 text-accent-700"><RiRocket2Line className="size-7" /></span>
                  <p className="text-title-3-medium text-text-primary">Token launching soon</p>
                  <p className="max-w-xs text-body-regular text-text-secondary">During the beta everyone is on Free. Buying $ENSHRINC opens here when the token is live.</p>
                </div>
              ) : (
                <div className="rounded-[22px] bg-app-tile p-5">
                  <p className="text-[22px] leading-7 text-text-primary">Buy $ENSHRINC</p>
                  <p className="mt-1 text-body-regular text-text-secondary">Paid from your Privy wallet. The new tier applies at once.</p>
                  <div className="mt-4 flex items-end gap-2">
                    <Input label="Amount (SOL)" value={sol} onChange={v => { setSol(v); setQuote(null) }} inputMode="decimal" className="flex-1" />
                    <Button variant="secondary" onClick={() => setQuote((parseFloat(sol) || 0) * 412000)}>Get quote</Button>
                  </div>
                  {quote !== null && (
                    <div className="screen-in mt-4 rounded-2xl bg-app-tray px-4 py-1">
                      <Row k="You get about" v={`${quote.toLocaleString()} $ENSHRINC`} />
                      <Row k="Paid from" v="Privy wallet · 9xQe…Lp2V" />
                    </div>
                  )}
                  <Button className="mt-4 h-12 w-full rounded-full" leadingIcon={RiWallet3Line} disabled={quote === null || busy}
                    onClick={() => { setBusy(true); setTimeout(() => { setBusy(false); setQuote(null); set({ tier: tier === 'Free' ? 'Holder' : 'Pro' }); toast.success('Bought.', { description: 'Your tier is updated.', actions: [{ label: 'View transaction', onClick: () => window.open('https://solscan.io', '_blank') }] }) }, 1200) }}>
                    {busy ? 'Buying…' : 'Buy with Privy wallet'}
                  </Button>
                  <p className="mt-3 text-caption-1-regular text-text-tertiary">$ENSHRINC gives access to features. No staking, no voting, no fee sharing, and no promise of a return.</p>
                </div>
              )}
            </Tray>
          </div>
          <Tray>
            <h2 className="mb-4 text-[22px] leading-7 text-text-primary">Tiers</h2>
            <div className="overflow-x-auto rounded-[22px] bg-app-tile">
              <table className="w-full min-w-[560px] text-left">
                <thead>
                  <tr className="border-b border-app-line">
                    <th className="p-5 text-body-regular font-normal text-text-secondary">Needed on Privy wallet</th>
                    {TIERS.map(t => (
                      <th key={t.name} className={cx('p-5 align-bottom', t.name === tier && 'bg-accent-50')}>
                        <span className="block text-title-3-medium text-text-primary">{t.name}{t.name === tier && <span className="ml-2 rounded-md bg-accent-500 px-1.5 py-0.5 text-caption-2-semibold text-white align-middle">You</span>}</span>
                        <span className="num block text-body-regular font-normal text-text-secondary">{t.need}</span>
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {ROWS.map(r => (
                    <tr key={r.label} className="border-b border-app-line last:border-0">
                      <td className="p-5 text-body-regular text-text-primary">{r.label}{r.note && <span className="block text-caption-1-regular text-text-tertiary">{r.note}</span>}</td>
                      {TIERS.map(t => {
                        const v = r.get(t)
                        return (
                          <td key={t.name} className={cx('num p-5 text-headline-regular text-text-primary', t.name === tier && 'bg-accent-50')}>
                            {v === true ? <RiCheckLine className="size-5 text-up" /> : v === false ? <RiSubtractLine className="size-5 text-text-disabled" /> : v}
                          </td>
                        )
                      })}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <p className="mt-4 flex items-center gap-1.5 text-caption-1-regular text-text-tertiary">Values are set by Enshrinc and may change. The fee can never exceed 1%, it’s capped in the program. <a className="inline-flex items-center gap-0.5 text-accent-600" href="https://verify.osec.io/status/HQgoVyoAXh8VRtiNAJ1Q6n6vP3EEL8eZTqrDsjbXYHGT" target="_blank" rel="noreferrer">Verified build<RiExternalLinkLine className="size-3" /></a></p>
          </Tray>
        </div>
      </div>
    </div>
  )
}
