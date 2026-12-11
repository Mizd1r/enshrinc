/* Enshrinc Launch (spec 6.1, hidden update): launch form with dev rules,
   public coin page (share card), dev's "My coins". */
import { useState } from 'react'
import { RiAlarmWarningLine, RiExternalLinkLine, RiFireLine, RiGlobalLine, RiImageAddLine, RiLock2Line, RiRocket2Line, RiShareLine, RiTelegramLine, RiTwitterXLine } from '@remixicon/react'
import { cx } from '@/utils/cx'
import { SegmentedControl, SegmentedControlItem } from '@/components/base/segmented-control/segmented-control'
import { Input } from '@/components/base/input/input'
import { Slider } from '@/components/base/slider/slider'
import { Switch } from '@/components/base/switch/switch'
import { Button } from '@/components/base/buttons/button'
import { Meter } from '@/components/base/meter/meter'
import { toast } from '@/components/base/toast/toast'
import { Mark, Row, Tray } from '@/src/ui/kit'
import { useFlows } from '@/src/flows/flows'
import { PageHead } from './trade'

export function SoonChip() {
  return <span className="rounded-full bg-accent-100 px-3 py-1 text-caption-1-semibold text-accent-700">Upcoming update · design preview</span>
}

function Enshrined({ className }: { className?: string }) {
  return <span className={cx('inline-flex items-center gap-1.5 rounded-full bg-app-ink px-3 py-1 text-caption-1-semibold text-app-panel', className)}><Mark className="size-3.5 text-accent-400" />dev wallet is enshrinc’d</span>
}

function LaunchForm() {
  const flows = useFlows()
  const [sell, setSell] = useState(2)
  const [lockOut, setLockOut] = useState(true)
  return (
    <div className="grid gap-4 lg:grid-cols-[1fr_380px]">
      <Tray>
        <div className="grid gap-4 rounded-[22px] bg-app-tile p-5 sm:grid-cols-[140px_1fr]">
          <button className="flex aspect-square flex-col items-center justify-center gap-2 rounded-3xl border-2 border-dashed border-app-line text-text-tertiary hover:border-accent-300 hover:text-accent-600">
            <RiImageAddLine className="size-7" /><span className="text-caption-1-medium">Image</span>
          </button>
          <div className="grid gap-3 sm:grid-cols-2">
            <Input label="Name" placeholder="Quantum Cat" />
            <Input label="Ticker" placeholder="QBIT" />
            <Input label="Website" placeholder="https://" leadingIcon={RiGlobalLine} />
            <Input label="X" placeholder="@handle" leadingIcon={RiTwitterXLine} />
            <Input label="Telegram" placeholder="t.me/…" leadingIcon={RiTelegramLine} />
            <Input label="Dev first buy (SOL)" placeholder="1.0" inputMode="decimal" />
          </div>
        </div>
        <div className="mt-4 rounded-[22px] bg-app-tile p-5">
          <p className="text-[22px] leading-7 text-text-primary">Dev rules</p>
          <p className="mt-1 text-body-regular text-text-secondary">Enforced by the program on the dev wallet. Buyers see them on the coin page.</p>
          <div className="mt-5">
            <div className="mb-2 flex justify-between text-body-regular"><span className="text-text-secondary">Dev can sell per day</span><span className="num text-text-primary">{sell}% of supply</span></div>
            <Slider aria-label="Dev can sell per day" minValue={0} maxValue={10} step={0.5} value={sell} onChange={v => setSell(v as number)} />
          </div>
          <div className="mt-4 flex items-center justify-between rounded-2xl bg-app-tray p-3">
            <div><p className="text-body-medium text-text-primary">Block token withdrawals</p><p className="text-caption-1-regular text-text-secondary">Dev tokens can only be sold under the rule above, never moved out.</p></div>
            <Switch isSelected={lockOut} onChange={setLockOut} aria-label="Block token withdrawals" />
          </div>
          <div className="mt-4 flex gap-3 rounded-2xl bg-warn-soft p-4 text-body-regular text-warn"><RiAlarmWarningLine className="mt-0.5 size-5 shrink-0" /><span><b className="font-semibold">Rules can be tightened later, never loosened.</b> Not by you, not by Enshrinc.</span></div>
        </div>
      </Tray>
      <Tray className="lg:self-start">
        <p className="mb-3 text-body-medium text-text-secondary">Preview</p>
        <CoinCard sell={sell} />
        <Button className="mt-4 h-14 w-full rounded-full text-[17px]" leadingIcon={RiRocket2Line} onClick={() => flows.sign({ title: 'Launch $QBIT', summary: [], chunks: 2, done: '$QBIT is live, dev wallet enshrinc’d' })}>Review & launch</Button>
      </Tray>
    </div>
  )
}

function CoinCard({ sell = 2 }: { sell?: number }) {
  return (
    <div className="overflow-hidden rounded-[24px] bg-app-tile">
      <div className="relative h-24 bg-[radial-gradient(120%_140%_at_20%_0%,#ac7ffb,#5e25e4_45%,#0a002d)]"><Enshrined className="absolute right-3 top-3" /></div>
      <div className="relative -mt-8 px-5 pb-5">
        <span className="grid size-16 place-items-center rounded-2xl bg-[#ec4899] text-[26px] font-semibold text-white ring-4 ring-app-tile">Q</span>
        <p className="mt-3 truncate text-title-2-medium text-text-primary">Quantum Cat</p>
        <p className="text-body-regular text-text-secondary">$QBIT · on pump.fun</p>
        <div className="mt-4 divide-y divide-app-line">
          <Row k="Dev can sell" v={`${sell}% / day`} />
          <Row k="Dev withdrawals" v={<span className="inline-flex items-center gap-1"><RiLock2Line className="size-4" />Blocked</span>} />
        </div>
      </div>
    </div>
  )
}

function CoinPage() {
  return (
    <div className="grid gap-4 lg:grid-cols-[1fr_360px]">
      <Tray>
        <div className="overflow-hidden rounded-[22px] bg-app-tile">
          <div className="relative h-40 bg-[radial-gradient(120%_140%_at_20%_0%,#ac7ffb,#5e25e4_45%,#0a002d)]"><Enshrined className="absolute bottom-4 left-5" /></div>
          <div className="flex flex-wrap items-end gap-4 px-5 pb-5 pt-4">
            <span className="relative -mt-14 grid size-24 place-items-center rounded-3xl bg-[#ec4899] text-[40px] font-semibold text-white ring-4 ring-app-tile">Q</span>
            <div className="min-w-0 flex-1"><p className="truncate text-[28px] leading-9 text-text-primary">Quantum Cat</p><p className="text-body-regular text-text-secondary">$QBIT · launched 3 days ago</p></div>
            <Button variant="secondary" className="h-11 rounded-full" leadingIcon={RiShareLine} onClick={() => toast.success('Link copied', { description: 'The page renders as a preview card on X.' })}>Share</Button>
          </div>
        </div>
        <div className="mt-4 grid gap-3 sm:grid-cols-3">
          <div className="rounded-[20px] bg-app-tile p-4"><p className="text-body-regular text-text-secondary">Dev sold today</p><p className="num mt-1 text-[22px] text-text-primary">0.8% <span className="text-body-regular text-text-tertiary">/ 2%</span></p><Meter className="mt-2" aria-label="Dev sold" value={40} /></div>
          <div className="rounded-[20px] bg-app-tile p-4"><p className="text-body-regular text-text-secondary">Creator fees</p><p className="num mt-1 text-[22px] text-text-primary">42.6 SOL</p></div>
          <div className="rounded-[20px] bg-app-tile p-4"><p className="flex items-center gap-1 text-body-regular text-text-secondary"><RiFireLine className="size-4 text-warn" />Bought back & burned</p><p className="num mt-1 text-[22px] text-text-primary">12.1 SOL <span className="text-body-regular text-text-tertiary">of $ENSHRINC</span></p></div>
        </div>
      </Tray>
      <Tray>
        <h2 className="mb-3 text-[22px] leading-7 text-text-primary">Dev rules</h2>
        <div className="rounded-[20px] bg-app-tile px-4 py-1">
          <Row k="Sell limit" v="2% of supply / day" /><Row k="Withdraw tokens" v="Never" /><Row k="Rules changed" v="Tightened once" /><Row k="Program" v={<a className="inline-flex items-center gap-1 text-accent-600" href="#">verified<RiExternalLinkLine className="size-3.5" /></a>} />
        </div>
        <h3 className="mb-2 mt-5 text-body-medium text-text-primary">Dev transactions</h3>
        <ul className="rounded-[20px] bg-app-tile px-4">
          {['Sold 0.4% · 2 h ago', 'Sold 0.4% · 9 h ago', 'Fee buyback 3.2 SOL · 1 d ago'].map(t => <li key={t} className="flex justify-between border-b border-app-line py-3 text-body-regular last:border-0"><span className="text-text-primary">{t}</span><RiExternalLinkLine className="size-4 text-foreground-icon-tertiary" /></li>)}
        </ul>
      </Tray>
    </div>
  )
}

function MyCoins() {
  const flows = useFlows()
  return (
    <Tray>
      <div className="overflow-x-auto rounded-[22px] bg-app-tile">
        <table className="w-full min-w-[640px] text-left">
          <thead><tr className="border-b border-app-line text-body-regular text-text-secondary"><th className="p-4 font-normal">Coin</th><th className="p-4 font-normal">Creator fees</th><th className="p-4 font-normal">Rules</th><th className="p-4 font-normal">Sold today</th><th className="p-4" /></tr></thead>
          <tbody>
            {[['Quantum Cat', 'QBIT', '42.6 SOL', '2% / day · no withdraw', 40], ['Lattice', 'LATTICE', '7.9 SOL', '1% / day · no withdraw', 0]].map(([n, t, f, r, s]) => (
              <tr key={t as string} className="border-b border-app-line last:border-0">
                <td className="p-4"><span className="text-headline-regular text-text-primary">{n}</span><span className="block text-caption-1-regular text-text-tertiary">${t}</span></td>
                <td className="num p-4 text-text-primary">{f}</td><td className="p-4 text-text-primary">{r}</td>
                <td className="p-4"><Meter aria-label="Sold today" value={s as number} className="w-28" /></td>
                <td className="p-4 text-right"><Button size="small" variant="secondary" onClick={() => flows.sign({ title: `Tighten rules for $${t}`, summary: [], chunks: 1, done: 'Rules tightened' })}>Tighten rules</Button></td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </Tray>
  )
}

export default function Launch() {
  const [tab, setTab] = useState('form')
  return (
    <div className="screen-in">
      <PageHead title="Enshrinc Launch" sub="A launchpad where the dev can’t rug: the dev wallet lives under on-chain rules." right={<SoonChip />} />
      <div className="rounded-t-[36px] bg-app-panel px-3 pb-6 pt-3 sm:px-4 sm:pt-4 lg:rounded-[36px]">
        <SegmentedControl aria-label="Launch view" selectedKeys={[tab]} onSelectionChange={k => { const v = [...k][0]; if (v) setTab(String(v)) }} className="mb-4">
          <SegmentedControlItem id="form">Launch a coin</SegmentedControlItem>
          <SegmentedControlItem id="page">Coin page</SegmentedControlItem>
          <SegmentedControlItem id="mine">My coins</SegmentedControlItem>
        </SegmentedControl>
        {tab === 'form' ? <LaunchForm /> : tab === 'page' ? <CoinPage /> : <MyCoins />}
      </div>
    </div>
  )
}
