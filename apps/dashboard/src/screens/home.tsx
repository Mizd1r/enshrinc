/* Home — copies the reference dashboard 1:1 in layout and design code,
   filled with Enshrinc wallet data (spec 5.3). */
import { useEffect, useMemo, useState } from 'react'
import {
  RiArrowDownLine, RiArrowLeftRightLine, RiArrowRightSLine, RiArrowUpDownLine, RiDownloadLine, RiExpandUpDownFill, RiExternalLinkLine,
  RiInboxLine, RiKey2Line, RiMore2Fill, RiMoreFill, RiQrCodeLine, RiRefreshLine, RiSearchLine, RiSendPlaneLine, RiUploadLine, RiWallet3Line,
  RiArrowUpLine, RiCloseCircleLine,
} from '@remixicon/react'
import { cx } from '@/utils/cx'
import { SegmentedControl, SegmentedControlItem } from '@/components/base/segmented-control/segmented-control'
import { Checkbox } from '@/components/base/checkbox/checkbox'
import { Skeleton } from '@/components/base/skeleton/skeleton'
import { Dropdown, DropdownItem, DropdownPopover, DropdownTrigger } from '@/components/base/dropdown/dropdown'
import { Select, SelectItem } from '@/components/base/select/select'
import { toast } from '@/components/base/toast/toast'
import { ACTIVITY, KEYS, POSITIONS, TOKENS, WALLET, totalUsd, useStore, type Activity } from '@/src/lib/store'
import { num, short, usd } from '@/src/lib/format'
import { useFlows } from '@/src/flows/flows'
import { CopyText, Delta, Empty, Shield, Spark, TokenIcon, Tray, Tri } from '@/src/ui/kit'

/* ── greeting + KPI row ─────────────────────────────────────────────── */

function Kpi({ label, value, delta, chip }: { label: string; value: string; delta?: number; chip?: { text: string; tone: 'up' | 'accent' | 'warn' } }) {
  const { demo } = useStore()
  return (
    <div className="min-w-0">
      <p className="text-headline-regular text-text-secondary">{label}</p>
      <div className="mt-2 flex items-center gap-2">
        {demo.loading ? <Skeleton className="h-9 w-32" /> : <span className="num text-[28px] leading-9 tracking-[-0.02em] text-text-primary xl:text-[34px] xl:leading-10">{value}</span>}
        {delta !== undefined && <Delta v={delta} />}
        {chip && <span className={cx('rounded-md px-1.5 py-0.5 text-caption-1-medium', chip.tone === 'up' && 'bg-up-soft text-up', chip.tone === 'accent' && 'bg-accent-100 text-accent-700', chip.tone === 'warn' && 'bg-warn-soft text-warn')}>{chip.text}</span>}
      </div>
    </div>
  )
}

export function Greeting() {
  const { demo } = useStore()
  const total = demo.empty ? 0 : totalUsd()
  const keyState = demo.viewOnly ? { v: 'Missing', chip: { text: 'view only', tone: 'warn' as const } } : demo.locked ? { v: 'Locked', chip: { text: 'on device', tone: 'accent' as const } } : { v: 'Ready', chip: { text: 'on device', tone: 'up' as const } }
  const limit = demo.tier === 'Free' ? 1 : demo.tier === 'Holder' ? 3 : 10
  return (
    <div className="flex flex-col gap-8 px-4 pb-8 pt-6 sm:px-8 sm:pb-12 sm:pt-12 xl:flex-row xl:items-end xl:justify-between">
      <div>
        <h1 className="font-display text-[34px] font-semibold leading-[1.1] tracking-[-0.02em] text-text-primary sm:text-[42px]">Welcome, {WALLET.name}</h1>
        <p className="mt-3 text-headline-regular text-text-secondary sm:text-[19px]">Your quantum-safe wallet on Solana. Withdrawals need your SHRINCS signature.</p>
      </div>
      <div className="grid grid-cols-2 gap-x-8 gap-y-6 sm:grid-cols-4 xl:gap-x-12">
        <Kpi label="Wallet value" value={usd(total, 0)} delta={demo.empty ? undefined : 2.6} />
        <Kpi label="Unrealized PnL" value={demo.empty ? '$0' : '+$1,284'} delta={demo.empty ? undefined : 9.1} />
        <Kpi label="Session keys" value={`${demo.empty ? 0 : KEYS.length} of ${limit}`} chip={{ text: `${demo.tier}`, tone: 'accent' }} />
        <Kpi label="SHRINCS key" value={keyState.v} chip={keyState.chip} />
      </div>
    </div>
  )
}

/* ── balance card ───────────────────────────────────────────────────── */

function ActionBtn({ icon: I, children, primary, onClick, disabled, title }: { icon: typeof RiWallet3Line; children: string; primary?: boolean; onClick: () => void; disabled?: boolean; title?: string }) {
  return (
    <button onClick={onClick} disabled={disabled} title={title}
      className={cx('flex h-14 items-center justify-center gap-3 rounded-full text-[17px] outline-none transition-colors duration-150 focus-visible:ring-2 focus-visible:ring-border-focus-ring disabled:cursor-not-allowed disabled:opacity-50 sm:h-16 sm:text-[18px]',
        primary ? 'bg-accent-500 text-white shadow-[inset_0_1px_0_rgba(255,255,255,.25)] hover:bg-accent-600' : 'bg-app-tile text-text-primary hover:bg-background-primary-hover')}>
      <I className="size-6" />{children}
    </button>
  )
}

function BalanceCard() {
  const { demo, go } = useStore()
  const flows = useFlows()
  const [cur, setCur] = useState('USD')
  const [spin, setSpin] = useState(false)
  const [bump, setBump] = useState(0)
  const total = demo.empty ? 0 : totalUsd() + bump
  const sol = total / TOKENS[0].price
  // a deposit landing: balance ticks up and flashes (spec 5.3)
  useEffect(() => {
    const t = setTimeout(() => { setBump(84.38); toast.success('+0.5 SOL received', { description: 'Deposit landed in your vault.' }) }, 9000)
    return () => clearTimeout(t)
  }, [])
  const [whole, cents] = (cur === 'USD' ? usd(total) : num(sol, 3) + ' SOL').split('.')
  return (
    <Tray className="flex flex-col gap-4">
      <div className="rounded-[22px] bg-app-tile p-5">
        <div className="flex items-start justify-between">
          <span className="grid size-12 place-items-center rounded-full bg-app-tray text-foreground-icon-primary"><RiWallet3Line className="size-6" /></span>
          <Select aria-label="Currency" selectedKey={cur} onSelectionChange={k => setCur(String(k))} size="sm" triggerClassName="rounded-full bg-app-tray border-transparent">
            <SelectItem id="USD" textValue="USD"><span className="flex items-center gap-1.5"><span className="grid size-5 place-items-center rounded-full bg-[#f5b300] text-[11px] font-semibold text-white">$</span>USD</span></SelectItem>
            <SelectItem id="SOL" textValue="SOL"><span className="flex items-center gap-1.5"><TokenIcon sym="SOL" size={20} />SOL</span></SelectItem>
          </Select>
        </div>
        <p className="mt-6 text-headline-regular text-text-secondary">Total balance</p>
        <div className="mt-2 flex flex-wrap items-end gap-x-2">
          {demo.loading ? <Skeleton className="h-14 w-64" /> : (
            <span key={total} className={cx('num rounded-lg text-[44px] font-medium leading-[52px] tracking-[-0.03em] text-text-primary sm:text-[52px] sm:leading-[60px]', bump > 0 && 'flash-up')}>
              {whole}<span className="text-text-tertiary">{cents !== undefined ? '.' + cents : ''}</span>
            </span>
          )}
          <button onClick={() => { setSpin(true); setTimeout(() => setSpin(false), 900) }} className="mb-2 inline-flex items-center gap-1 text-body-regular text-text-secondary hover:text-text-primary">
            <RiRefreshLine className={cx('size-4', spin && 'animate-spin')} />Refresh
          </button>
        </div>
        <div className="mt-4 flex flex-wrap items-center gap-x-3 gap-y-2 border-t border-app-line pt-4">
          <CopyText value={WALLET.address} label={<span className="num font-mono">{short(WALLET.address, 4)}</span>} />
          <a href={`https://solscan.io/account/${WALLET.address}`} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 text-body-medium text-text-secondary hover:text-text-primary">Solscan<RiExternalLinkLine className="size-3.5" /></a>
          <Shield className="ml-auto" />
        </div>
      </div>
      <div className="grid grid-cols-2 gap-3">
        <ActionBtn icon={RiQrCodeLine} primary onClick={flows.receive}>Receive</ActionBtn>
        <ActionBtn icon={RiUploadLine} onClick={() => flows.send()} disabled={demo.viewOnly} title={demo.viewOnly ? 'Needs the SHRINCS key on this device' : undefined}>Withdraw</ActionBtn>
        <ActionBtn icon={RiArrowLeftRightLine} onClick={() => go('trade')}>Swap & trade</ActionBtn>
        <ActionBtn icon={RiKey2Line} onClick={() => go('keys')}>Session keys</ActionBtn>
      </div>
    </Tray>
  )
}

/* ── your assets (2×2 tiles) ────────────────────────────────────────── */

function AssetsCard() {
  const { demo, go } = useStore()
  const flows = useFlows()
  const [ago, setAgo] = useState(4)
  useEffect(() => { const t = setInterval(() => setAgo(a => (a >= 30 ? 1 : a + 1)), 1000); return () => clearInterval(t) }, [])
  return (
    <Tray className="flex flex-col">
      <div className="mb-4 flex items-start justify-between gap-3">
        <div>
          <h2 className="text-[22px] leading-7 text-text-primary">Your assets</h2>
          <p className="mt-1 text-body-regular text-text-secondary">Live tracking your vault</p>
        </div>
        <div className="flex items-center gap-2 text-body-regular text-text-secondary">
          <span className="num">Updated {ago} sec</span>
          <button aria-label="Refresh" onClick={() => setAgo(0)} className="grid size-9 place-items-center rounded-full bg-app-tile text-foreground-icon-primary hover:bg-background-primary-hover"><RiRefreshLine className="size-[18px]" /></button>
        </div>
      </div>
      {demo.empty ? (
        <div className="flex flex-1 items-center rounded-[20px] bg-app-tile">
          <Empty icon={RiInboxLine} title="Empty" text="Use Receive to deposit SOL or any SPL token from any wallet or exchange." action={<button onClick={flows.receive} className="rounded-full bg-accent-500 px-4 py-2 text-body-medium text-white">Receive</button>} />
        </div>
      ) : (
        <div className="grid flex-1 grid-cols-2 gap-3">
          {TOKENS.slice(0, 4).map(t => (
            <button key={t.sym} onClick={() => go('trade')} className="flex min-w-0 flex-col justify-between gap-4 rounded-[20px] bg-app-tile p-3 text-left outline-none transition-colors duration-150 hover:bg-background-primary-hover focus-visible:ring-2 focus-visible:ring-border-focus-ring sm:p-4">
              <span className="flex items-center gap-2.5">
                <TokenIcon sym={t.sym} size={36} />
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-body-medium text-text-primary sm:text-headline-regular">{t.name}</span>
                  <span className="num block truncate text-caption-2-regular text-text-tertiary">{num(t.amount, 2)} {t.sym}</span>
                </span>
                <RiArrowRightSLine className="size-4 shrink-0 text-foreground-icon-tertiary" />
              </span>
              <span className="flex items-end justify-between gap-1">
                {demo.loading ? <Skeleton className="h-7 w-20" /> : <span className="num truncate text-[22px] leading-7 tracking-[-0.02em] text-text-primary sm:text-[26px] sm:leading-8">{usd(t.amount * t.price, 0)}</span>}
                <Tri v={t.ch24} />
              </span>
            </button>
          ))}
        </div>
      )}
    </Tray>
  )
}

/* ── allocation (reference "Market leaders") ────────────────────────── */

function AllocationCard() {
  const { demo } = useStore()
  const [period, setPeriod] = useState('month')
  const groups = useMemo(() => {
    const sol = TOKENS[0], usdc = TOKENS[1]
    const memes = TOKENS.slice(2)
    const memeV = memes.reduce((s, t) => s + t.amount * t.price, 0)
    return [
      { name: 'Solana', sym: 'SOL', v: sol.amount * sol.price, ch: period === 'week' ? 1.2 : 3.1, color: 'var(--color-chart-1)' },
      { name: 'Stablecoins', sym: 'USDC', v: usdc.amount * usdc.price, ch: 0.01, color: 'var(--color-chart-2)' },
      { name: 'Memecoins', sym: `${memes.length} tokens`, v: memeV, ch: period === 'week' ? 4.4 : 11.3, color: 'var(--color-chart-3)' },
    ]
  }, [period])
  const total = groups.reduce((s, g) => s + g.v, 0)
  return (
    <Tray className="flex flex-col">
      <div className="mb-5 flex items-start justify-between">
        <h2 className="text-[22px] leading-7 text-text-primary">Allocation</h2>
        <SegmentedControl aria-label="Period" selectedKeys={[period]} onSelectionChange={k => { const v = [...k][0]; if (v) setPeriod(String(v)) }}>
          <SegmentedControlItem id="week">Week</SegmentedControlItem>
          <SegmentedControlItem id="month">Month</SegmentedControlItem>
        </SegmentedControl>
      </div>
      <div className="rounded-[20px] bg-app-tile p-3">
        {demo.empty ? <div className="h-[86px] rounded-xl bg-app-tray" /> : (
          <div className="flex gap-1.5">
            {groups.map(g => (
              <div key={g.name} className="min-w-[56px] transition-[flex-grow] duration-500" style={{ flexGrow: Math.max(g.v / total, 0.12) }}>
                <p className="mb-2 flex items-center gap-1 border-l border-app-line pl-2 text-caption-1-medium text-up"><span className="text-[9px]">▲</span>{g.ch.toFixed(1)}%</p>
                <div className="hatch h-16 rounded-xl" style={{ backgroundColor: g.color }} />
              </div>
            ))}
          </div>
        )}
      </div>
      <ul className="mt-4 flex flex-1 flex-col justify-between">
        {groups.map((g, i) => (
          <li key={g.name} className={cx('flex items-center gap-3 py-3', i > 0 && 'border-t border-app-line')}>
            <span className="size-3 rounded-[4px]" style={{ background: g.color }} />
            <span className="text-headline-regular text-text-primary sm:text-[19px]">{g.name} <span className="text-text-secondary">({g.sym})</span></span>
            <span className="num ml-auto text-headline-regular text-text-secondary">{Math.round((g.v / total) * 100) || 0}%:</span>
            <span className="num w-[104px] text-right text-headline-medium text-text-primary">{demo.empty ? '$0' : usd(g.v, 0)}</span>
          </li>
        ))}
      </ul>
    </Tray>
  )
}

/* ── recent activity (reference "Top assets") ───────────────────────── */

export const KIND_ICON: Record<Activity['kind'], typeof RiArrowDownLine> = {
  Deposit: RiDownloadLine, Withdraw: RiSendPlaneLine, Buy: RiArrowUpLine, Sell: RiArrowDownLine, 'Key created': RiKey2Line, 'Key revoked': RiCloseCircleLine,
}
export const KIND_TONE: Record<Activity['kind'], string> = {
  Deposit: 'bg-accent-100 text-accent-700', Withdraw: 'bg-app-tray text-foreground-icon-primary', Buy: 'bg-up-soft text-up', Sell: 'bg-warn-soft text-warn', 'Key created': 'bg-app-tray text-foreground-icon-primary', 'Key revoked': 'bg-down-soft text-down',
}

function ActivityCard() {
  const { demo, go } = useStore()
  const [sort, setSort] = useState<'time' | 'amount'>('time')
  const rows = ACTIVITY.slice(0, 5)
  return (
    <Tray className="flex flex-col">
      <div className="mb-5 flex items-center justify-between">
        <h2 className="text-[22px] leading-7 text-text-primary">Recent activity</h2>
        <Dropdown>
          <DropdownTrigger aria-label="Activity menu" className="grid size-9 place-items-center rounded-full text-foreground-icon-primary hover:bg-app-tile"><RiMoreFill className="size-5" /></DropdownTrigger>
          <DropdownPopover aria-label="Activity menu" className="w-48 p-1.5" placement="bottom end">
            <DropdownItem onSelect={() => go('history')} className="px-2 py-1.5 text-body-medium text-text-primary">All history</DropdownItem>
            <DropdownItem onSelect={() => toast.info('Export started', { description: 'CSV of all operations.' })} className="px-2 py-1.5 text-body-medium text-text-primary">Export CSV</DropdownItem>
          </DropdownPopover>
        </Dropdown>
      </div>
      {demo.empty ? <Empty icon={RiInboxLine} title="No activity yet." /> : (
        <>
          <div className="grid grid-cols-[1fr_auto_88px] gap-3 border-b border-app-line pb-3 text-body-regular text-text-secondary">
            <button className="flex items-center gap-1 text-left" onClick={() => setSort('time')}>Operation <RiExpandUpDownFill className="size-3.5" /></button>
            <button className="flex items-center gap-1" onClick={() => setSort('amount')}>Amount <RiExpandUpDownFill className="size-3.5" /></button>
            <span className="text-right">Status</span>
          </div>
          <ul className="flex-1">
            {(sort === 'amount' ? [...rows].sort((a, b) => a.amount.localeCompare(b.amount)) : rows).map(a => {
              const I = KIND_ICON[a.kind]
              return (
                <li key={a.id} className="grid grid-cols-[1fr_auto_88px] items-center gap-3 border-b border-app-line py-3.5 last:border-0">
                  <span className="flex min-w-0 items-center gap-3">
                    <span className={cx('grid size-10 shrink-0 place-items-center rounded-full', KIND_TONE[a.kind])}><I className="size-5" /></span>
                    <span className="min-w-0">
                      <span className="block truncate text-headline-regular text-text-primary">{a.kind}{a.token !== '—' ? ` ${a.token}` : ''}</span>
                      <span className="block truncate text-body-regular text-text-tertiary">{a.time}{a.key ? ` · ${a.key} key` : ''}</span>
                    </span>
                  </span>
                  <span className="num text-right text-headline-regular text-text-primary">{a.amount.split(' ')[0]}</span>
                  <span className={cx('justify-self-end text-body-medium', a.status === 'Confirmed' ? 'text-up' : a.status === 'Pending' ? 'text-warn' : 'text-down')}>{a.status}</span>
                </li>
              )
            })}
          </ul>
          <button onClick={() => go('history')} className="mt-2 self-start text-body-medium text-accent-600 hover:text-accent-700">All history →</button>
        </>
      )}
    </Tray>
  )
}

/* ── positions (reference "Transactions history") ───────────────────── */

function PositionsCard() {
  const { demo, go } = useStore()
  const [q, setQ] = useState('')
  const [range, setRange] = useState('1y')
  const rows = POSITIONS.filter(p => p.sym.toLowerCase().includes(q.toLowerCase()))
  return (
    <Tray className="flex min-w-0 flex-col">
      <div className="mb-5 flex flex-wrap items-center gap-3">
        <h2 className="mr-auto text-[22px] leading-7 text-text-primary">Positions</h2>
        <label className="flex h-10 items-center gap-2 rounded-full px-3 text-body-regular text-text-secondary focus-within:bg-app-tile">
          <RiSearchLine className="size-5" />
          <input value={q} onChange={e => setQ(e.target.value)} placeholder="Search" className="w-28 bg-transparent text-text-primary outline-none placeholder:text-text-secondary" />
        </label>
        <SegmentedControl aria-label="Range" variant="plain" selectedKeys={[range]} onSelectionChange={k => { const v = [...k][0]; if (v) setRange(String(v)) }}>
          {['1d', '7d', '1m', '1y'].map(r => <SegmentedControlItem key={r} id={r}>{r.toUpperCase()}</SegmentedControlItem>)}
        </SegmentedControl>
      </div>
      <div className="min-w-0 overflow-x-auto rounded-[20px] bg-app-tile">
        <table className="w-full min-w-[720px] text-left">
          <thead>
            <tr className="border-b border-app-line text-headline-regular text-text-secondary">
              <th className="w-12 py-4 pl-5"><Checkbox aria-label="Select all" /></th>
              <th className="py-4 font-normal">Token</th>
              <th className="py-4 font-normal">Value</th>
              <th className="py-4 font-normal">Unrealized</th>
              <th className="py-4 font-normal">Realized</th>
              <th className="py-4 font-normal">Price graph</th>
              <th className="border-l border-app-line py-4 pl-6 pr-5 font-normal">Action</th>
            </tr>
          </thead>
          <tbody>
            {(demo.empty ? [] : rows).map(p => {
              const t = TOKENS.find(x => x.sym === p.sym)!
              return (
                <tr key={p.sym} className="border-b border-app-line last:border-0">
                  <td className="py-3.5 pl-5"><Checkbox aria-label={`Select ${p.sym}`} /></td>
                  <td className="py-3.5">
                    <span className="flex items-center gap-3">
                      <TokenIcon sym={p.sym} size={44} />
                      <span className="min-w-0">
                        <span className="block max-w-[170px] truncate text-headline-regular text-text-primary" title={t.name}>{t.name}</span>
                        <span className="block text-body-regular text-text-tertiary">{p.sym}</span>
                      </span>
                    </span>
                  </td>
                  <td className="num py-3.5 text-headline-regular text-text-primary">{demo.loading ? <Skeleton className="h-5 w-16" /> : usd(p.value, 0)}</td>
                  <td className={cx('num py-3.5 text-headline-regular', p.unreal >= 0 ? 'text-up' : 'text-down')}>{p.unreal >= 0 ? '+' : ''}{p.unreal}%</td>
                  <td className="num py-3.5 text-headline-regular text-text-primary">{p.real ? usd(p.real, 0) : '—'}</td>
                  <td className="py-3.5"><Spark data={p.spark} /></td>
                  <td className="border-l border-app-line py-3.5 pl-6 pr-5">
                    <Dropdown>
                      <DropdownTrigger aria-label={`Actions for ${p.sym}`} className="grid size-9 place-items-center rounded-full text-foreground-icon-primary hover:bg-app-tray"><RiMore2Fill className="size-5 rotate-90" /></DropdownTrigger>
                      <DropdownPopover aria-label="Position actions" className="w-44 p-1.5" placement="bottom end">
                        {[25, 50, 100].map(x => (
                          <DropdownItem key={x} onSelect={() => demo.paused ? toast.error('Trading is paused', { description: 'Withdrawals still work.' }) : toast.success('Trade sent.', { description: `Selling ${x}% of ${p.sym}.`, actions: [{ label: 'View transaction', onClick: () => window.open('https://solscan.io', '_blank') }] })} className="px-2 py-1.5 text-body-medium text-text-primary">Sell {x}%</DropdownItem>
                        ))}
                        <DropdownItem onSelect={() => go('trade')} className="px-2 py-1.5 text-body-medium text-text-primary">Open in terminal</DropdownItem>
                      </DropdownPopover>
                    </Dropdown>
                  </td>
                </tr>
              )
            })}
          </tbody>
        </table>
        {(demo.empty || rows.length === 0) && <Empty icon={RiArrowUpDownLine} title="No positions yet." text="Buy a token in the terminal and it shows up here." />}
      </div>
    </Tray>
  )
}

export function Home() {
  return (
    <div className="screen-in">
      <Greeting />
      <div className="rounded-t-[36px] bg-app-panel px-3 pb-6 pt-3 sm:px-4 sm:pt-4 lg:rounded-[36px]">
        <div className="grid gap-4 lg:grid-cols-3">
          <BalanceCard />
          <AssetsCard />
          <AllocationCard />
          <ActivityCard />
          <div className="min-w-0 lg:col-span-2"><PositionsCard /></div>
        </div>
      </div>
    </div>
  )
}

