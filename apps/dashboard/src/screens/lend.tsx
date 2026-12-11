/* Lend your bag (spec 6.2, hidden update): trader showcase, new mandate,
   mandate view for owner and trader. */
import { useState } from 'react'
import { RiHandCoinLine, RiLinkM, RiShieldCheckLine, RiUserStarLine } from '@remixicon/react'
import { SegmentedControl, SegmentedControlItem } from '@/components/base/segmented-control/segmented-control'
import { Input } from '@/components/base/input/input'
import { Button } from '@/components/base/buttons/button'
import { Slider } from '@/components/base/slider/slider'
import { toast } from '@/components/base/toast/toast'
import { useStore } from '@/src/lib/store'
import { useFlows } from '@/src/flows/flows'
import { Delta, Row, Spark, Tray } from '@/src/ui/kit'
import { TOKENS } from '@/src/lib/store'
import { PageHead } from './trade'
import { SoonChip } from './launch'

const TRADERS = [
  { name: '@lattice_lord', pnl: 38.4, vol: '1,240 SOL', trades: 412, dd: -9.1, mandates: 6, spark: TOKENS[4].spark },
  { name: '@slowcurve', pnl: 12.7, vol: '380 SOL', trades: 96, dd: -3.4, mandates: 3, spark: TOKENS[2].spark },
  { name: '@pumpmonk', pnl: -4.2, vol: '2,910 SOL', trades: 1088, dd: -22.6, mandates: 11, spark: TOKENS[3].spark },
]

function Showcase({ onOffer }: { onOffer: () => void }) {
  return (
    <div className="grid gap-4 lg:grid-cols-3">
      {TRADERS.map(t => (
        <Tray key={t.name}>
          <div className="rounded-[22px] bg-app-tile p-5">
            <div className="flex items-center gap-3">
              <span className="grid size-12 place-items-center rounded-full bg-accent-100 text-accent-700"><RiUserStarLine className="size-6" /></span>
              <div className="min-w-0"><p className="truncate text-title-3-medium text-text-primary">{t.name}</p><p className="text-caption-1-regular text-text-tertiary">{t.mandates} mandates · on-chain PnL</p></div>
            </div>
            <div className="mt-4 flex items-end justify-between"><div><p className="text-body-regular text-text-secondary">PnL, all mandates</p><p className="num text-[28px] leading-9 text-text-primary">{t.pnl > 0 ? '+' : ''}{t.pnl}%</p></div><Spark data={t.spark} className="w-28" /></div>
            <div className="mt-3 divide-y divide-app-line"><Row k="Volume" v={t.vol} /><Row k="Trades" v={t.trades} /><Row k="Max drawdown" v={<span className="text-down">{t.dd}%</span>} /></div>
          </div>
          <Button className="mt-3 h-12 w-full rounded-full" leadingIcon={RiHandCoinLine} onClick={onOffer}>Offer a mandate</Button>
        </Tray>
      ))}
    </div>
  )
}

function NewMandate() {
  const flows = useFlows()
  const [share, setShare] = useState(20)
  return (
    <div className="grid gap-4 lg:grid-cols-[1fr_380px]">
      <Tray>
        <div className="grid gap-3 rounded-[22px] bg-app-tile p-5 sm:grid-cols-2">
          <Input label="Trader" placeholder="@handle" />
          <Input label="Amount (SOL)" placeholder="10" inputMode="decimal" />
          <Input label="Per-trade limit (SOL)" placeholder="1" />
          <Input label="Daily limit (SOL)" placeholder="5" />
          <Input label="Max slippage (%)" placeholder="10" />
          <Input label="Term (days)" placeholder="30" />
          <div className="sm:col-span-2">
            <div className="mb-2 flex justify-between text-body-regular"><span className="text-text-secondary">Trader’s share of profit</span><span className="num text-text-primary">{share}%</span></div>
            <Slider aria-label="Trader share" minValue={5} maxValue={50} step={5} value={share} onChange={v => setShare(v as number)} />
            <p className="mt-2 text-caption-1-regular text-text-tertiary">Paid only from realized profit above the high-water mark.</p>
          </div>
        </div>
      </Tray>
      <Tray className="lg:self-start">
        <div className="rounded-[22px] bg-app-tile px-4 py-1"><Row k="Funds stay in" v="Your vault" /><Row k="Trader can withdraw" v={<span className="text-up">Never</span>} /><Row k="You can close" v="Any time" /></div>
        <Button className="mt-4 h-14 w-full rounded-full" leadingIcon={RiShieldCheckLine} onClick={() => flows.sign({ title: 'Sign mandate', summary: [], chunks: 2, done: 'Mandate signed. Invite link ready' })}>Review & sign</Button>
        <Button variant="secondary" className="mt-2 h-12 w-full rounded-full" leadingIcon={RiLinkM} onClick={() => toast.success('Invite link copied')}>Copy invite link</Button>
      </Tray>
    </div>
  )
}

function Mandate() {
  const [who, setWho] = useState('owner')
  return (
    <Tray>
      <div className="mb-4 flex flex-wrap items-center gap-3">
        <SegmentedControl aria-label="Viewer" selectedKeys={[who]} onSelectionChange={k => { const v = [...k][0]; if (v) setWho(String(v)) }}>
          <SegmentedControlItem id="owner">Owner view</SegmentedControlItem><SegmentedControlItem id="trader">Trader view</SegmentedControlItem>
        </SegmentedControl>
        {who === 'trader' && <span className="rounded-full bg-warn-soft px-3 py-1 text-caption-1-semibold text-warn">You’re trading @alex’s money</span>}
      </div>
      <div className="grid gap-3 sm:grid-cols-4">
        {[['Current PnL', '+2.84 SOL', 14.2], ['High-water mark', '22.84 SOL'], ['Trader share accrued', '0.57 SOL'], ['Days left', '19']].map(([k, v, d]) => (
          <div key={k as string} className="rounded-[20px] bg-app-tile p-4"><p className="text-body-regular text-text-secondary">{k}</p><p className="num mt-1 flex items-center gap-2 text-[22px] text-text-primary">{v}{d !== undefined && <Delta v={d as number} />}</p></div>
        ))}
      </div>
      {who === 'owner' && <Button variant="secondary" className="mt-4 h-12 rounded-full px-5" onClick={() => toast.info('Mandate closed', { description: 'Positions stay in your vault.' })}>Close mandate</Button>}
    </Tray>
  )
}

export default function Lend() {
  const { demo } = useStore()
  const [tab, setTab] = useState('traders')
  return (
    <div className="screen-in">
      <PageHead title="Lend your bag" sub="Let a trader trade your money inside your rules. Funds never leave your vault." right={<SoonChip />} />
      <div className="rounded-t-[36px] bg-app-panel px-3 pb-6 pt-3 sm:px-4 sm:pt-4 lg:rounded-[36px]">
        {demo.tier === 'Free' && <p className="mb-4 rounded-2xl bg-accent-50 p-4 text-body-regular text-accent-800">Lend your bag is for Holder and Pro tiers.</p>}
        <SegmentedControl aria-label="Lend view" selectedKeys={[tab]} onSelectionChange={k => { const v = [...k][0]; if (v) setTab(String(v)) }} className="mb-4">
          <SegmentedControlItem id="traders">Traders</SegmentedControlItem><SegmentedControlItem id="new">New mandate</SegmentedControlItem><SegmentedControlItem id="mandate">Mandate</SegmentedControlItem>
        </SegmentedControl>
        {tab === 'traders' ? <Showcase onOffer={() => setTab('new')} /> : tab === 'new' ? <NewMandate /> : <Mandate />}
      </div>
    </div>
  )
}
