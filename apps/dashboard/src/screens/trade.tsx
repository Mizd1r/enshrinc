/* Trade terminal (spec 5.6): search, token card, chart, trade panel with
   session-key rules explained inline, positions and trades. */
import { useMemo, useState } from 'react'
import {
  RiCloseLine, RiExternalLinkLine, RiGlobalLine, RiKey2Line, RiSearchLine, RiTelegramLine, RiTwitterXLine, RiErrorWarningLine, RiFlashlightLine, RiInformationLine,
} from '@remixicon/react'
import { cx } from '@/utils/cx'
import { AreaChartCard } from '@/components/application/charts/area-chart-card'
import { SegmentedControl, SegmentedControlItem } from '@/components/base/segmented-control/segmented-control'
import { Select, SelectItem } from '@/components/base/select/select'
import { Slider } from '@/components/base/slider/slider'
import { Button } from '@/components/base/buttons/button'
import { Meter } from '@/components/base/meter/meter'
import { toast } from '@/components/base/toast/toast'
import { KEYS, POSITIONS, TOKENS, useStore } from '@/src/lib/store'
import { num, short, usd } from '@/src/lib/format'
import { CopyText, Delta, Empty, Row, TokenIcon, Tray, Tri } from '@/src/ui/kit'

const MINT = 'QBiTqv3cAt7mZ1pump9xHfU2LrK8sWnE4dY6oPj5Zpump'

function PageHead({ title, sub, right }: { title: string; sub: string; right?: React.ReactNode }) {
  return (
    <div className="flex flex-col gap-5 px-4 pb-6 pt-6 sm:px-8 sm:pb-10 sm:pt-12 lg:flex-row lg:items-end lg:justify-between">
      <div>
        <h1 className="font-display text-[34px] font-semibold leading-[1.1] tracking-[-0.02em] text-text-primary sm:text-[42px]">{title}</h1>
        <p className="mt-3 text-headline-regular text-text-secondary sm:text-[19px]">{sub}</p>
      </div>
      {right}
    </div>
  )
}
export { PageHead }

function mcapSeries(sym: string) {
  const t = TOKENS.find(x => x.sym === sym)!
  const base = sym === 'QBIT' ? 4.12e6 : t.price * 1e9
  const mk = (n: number, lab: (i: number) => string, k = 1) => {
    const d = t.spark.slice(0, n).map((v, i) => ({ label: lab(i), mcap: Math.round(base * (0.55 + (v / 100) * 0.7 * k)) }))
    d[d.length - 1].mcap = Math.round(base)
    return d
  }
  const r = (id: string, label: string, data: { label: string; mcap: number }[], delta: number) => ({ id, label, data, delta, headline: base })
  return [
    r('1h', 'Last hour', mk(12, i => `${i * 5}m`), t.ch24 / 400),
    r('1d', 'Last 24h', mk(24, i => `${i}:00`), t.ch24 / 100),
    r('1w', 'Last 7 days', mk(7, i => ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'][i], 1.4), t.ch24 / 60),
  ]
}
const compactUsd = (n: number) => (n >= 1e9 ? '$' + (n / 1e9).toFixed(2) + 'B' : n >= 1e6 ? '$' + (n / 1e6).toFixed(2) + 'M' : '$' + Math.round(n / 1e3) + 'K')

function TokenCard({ sym }: { sym: string }) {
  const t = TOKENS.find(x => x.sym === sym)!
  const curve = sym === 'QBIT'
  return (
    <Tray className="flex flex-col gap-4">
      <div className="rounded-[22px] bg-app-tile p-5">
        <div className="flex flex-wrap items-start gap-4">
          <TokenIcon sym={sym} size={56} />
          <div className="min-w-0 flex-1">
            {/* name is untrusted: truncate, never wrap into the layout */}
            <p className="truncate text-[24px] leading-8 text-text-primary" title={t.name}>{t.name}</p>
            <p className="flex flex-wrap items-center gap-2 text-body-regular text-text-secondary">
              <span className="font-medium text-text-primary">${sym}</span>
              <span>·</span>
              <CopyText value={MINT} label={<span className="font-mono">Mint {short(MINT, 4)}</span>} />
            </p>
          </div>
          <div className="flex w-full items-center gap-1.5 sm:w-auto">
            {[{ I: RiGlobalLine, l: 'Website' }, { I: RiTelegramLine, l: 'Telegram' }, { I: RiTwitterXLine, l: 'X' }, { I: RiExternalLinkLine, l: 'Solscan' }].map(({ I, l }) => (
              <a key={l} href="#" onClick={e => e.preventDefault()} aria-label={l} title={l} className="grid size-10 place-items-center rounded-full bg-app-tray text-foreground-icon-primary hover:bg-background-primary-hover"><I className="size-[18px]" /></a>
            ))}
          </div>
        </div>
        <div className="mt-6 flex flex-wrap items-end gap-x-6 gap-y-4">
          <div>
            <p className="text-body-regular text-text-secondary">Price</p>
            <p className="num mt-1 flex items-center gap-2 text-[40px] leading-[48px] tracking-[-0.03em] text-text-primary">${t.price < 0.01 ? t.price.toFixed(5) : t.price.toFixed(2)} <Delta v={t.ch24} /></p>
          </div>
          <div className="ml-auto min-w-[220px] flex-1 sm:max-w-[300px]">
            <div className="mb-1.5 flex items-center justify-between text-body-regular">
              <span className="text-text-secondary">Stage</span>
              <span className="text-text-primary">{curve ? 'pump.fun curve · 72%' : 'Migrated · PumpSwap'}</span>
            </div>
            <Meter aria-label="Bonding curve progress" value={curve ? 72 : 100} tone={curve ? 'accent' : 'success'} />
          </div>
        </div>
      </div>
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        {[['Market cap', curve ? '$4.12M' : '$918M'], ['Liquidity', curve ? '$186K' : '$31.4M'], ['Volume 24h', curve ? '$2.9M' : '$88M'], ['Holders', curve ? '6,412' : '214K']].map(([k, v]) => (
          <div key={k} className="rounded-[20px] bg-app-tile p-4">
            <p className="text-body-regular text-text-secondary">{k}</p>
            <p className="num mt-1 text-[22px] leading-7 text-text-primary">{v}</p>
          </div>
        ))}
      </div>
    </Tray>
  )
}

type Side = 'buy' | 'sell'

function TradePanel({ sym }: { sym: string }) {
  const { demo, go } = useStore()
  const t = TOKENS.find(x => x.sym === sym)!
  const [side, setSide] = useState<Side>('buy')
  const [amount, setAmount] = useState('0.5')
  const [keyId, setKeyId] = useState(KEYS[0].id)
  const [slip, setSlip] = useState(5)
  const key = KEYS.find(k => k.id === keyId)!
  const a = parseFloat(amount) || 0
  const solIn = side === 'buy' ? a : (a / 100) * ((POSITIONS.find(p => p.sym === sym)?.value ?? 0) / TOKENS[0].price)
  const out = side === 'buy' ? (solIn * TOKENS[0].price) / t.price : solIn
  const impact = Math.min(9.9, solIn * 0.42)
  const feePct = demo.tier === 'Pro' ? 0.5 : demo.tier === 'Holder' ? 0.75 : 1
  const left = key.daily - key.used
  const noKeys = demo.empty

  // explain which key rule a trade would break (spec 5.6)
  const rule = useMemo(() => {
    if (key.preset === 'Safe' && !['SOL', 'USDC'].includes(sym)) return `Token not allowed for this key. “${key.name}” only trades SOL and USDC.`
    if (solIn > key.perTrade) return `Above per-trade limit: max ${key.perTrade} SOL for “${key.name}”.`
    if (solIn > left) return `Daily limit left: ${num(left, 2)} SOL. It resets in 9 h.`
    if (slip > key.slippage) return `Slippage above key’s max: ${key.slippage}%.`
    return null
  }, [key, sym, solIn, left, slip])

  const blocked = demo.paused || demo.viewOnly || !!rule || a <= 0
  return (
    <Tray className="flex flex-col gap-4">
      <SegmentedControl aria-label="Side" selectedKeys={[side]} onSelectionChange={k => { const v = [...k][0]; if (v) { setSide(v as Side); setAmount(v === 'buy' ? '0.5' : '50') } }} className="w-full [&>*]:flex-1">
        <SegmentedControlItem id="buy">Buy</SegmentedControlItem>
        <SegmentedControlItem id="sell">Sell</SegmentedControlItem>
      </SegmentedControl>

      <div className="rounded-[20px] bg-app-tile p-4">
        <div className="flex items-center justify-between text-body-regular">
          <span className="text-text-secondary">Amount</span>
          <span className="num text-text-tertiary">{side === 'buy' ? `Vault: ${num(TOKENS[0].amount, 2)} SOL` : `Position: ${usd(POSITIONS.find(p => p.sym === sym)?.value ?? 0, 0)}`}</span>
        </div>
        <div className="mt-2 flex items-baseline gap-2">
          <input value={amount} onChange={e => setAmount(e.target.value.replace(/[^0-9.]/g, ''))} inputMode="decimal" aria-label="Amount"
            className="num w-full min-w-0 bg-transparent text-[36px] leading-[44px] tracking-[-0.03em] text-text-primary outline-none" />
          <span className="text-headline-medium text-text-secondary">{side === 'buy' ? 'SOL' : '%'}</span>
        </div>
        <div className="mt-3 grid grid-cols-4 gap-2">
          {(side === 'buy' ? ['0.1', '0.5', '1', '2'] : ['25', '50', '75', '100']).map(p => (
            <button key={p} onClick={() => setAmount(p)} className={cx('h-9 rounded-full text-body-medium transition-colors duration-150', amount === p ? 'bg-app-ink text-app-panel' : 'bg-app-tray text-text-primary hover:bg-background-primary-hover')}>
              {side === 'buy' ? `${p} SOL` : `${p}%`}
            </button>
          ))}
        </div>
      </div>

      {noKeys ? (
        <div className="rounded-[20px] bg-app-tile p-4">
          <p className="text-body-medium text-text-primary">No session key yet</p>
          <p className="mt-1 text-body-regular text-text-secondary">A session key trades inside your vault without a signature per trade. It can never withdraw.</p>
          <Button className="mt-3" leadingIcon={RiKey2Line} onClick={() => go('keys')}>Create a session key</Button>
        </div>
      ) : (
        <div className="rounded-[20px] bg-app-tile p-4">
          <Select label="Session key" selectedKey={keyId} onSelectionChange={k => setKeyId(String(k))} triggerClassName="w-full" popoverClassName="w-(--trigger-width)" className="gap-1.5">
            {KEYS.map(k => <SelectItem key={k.id} id={k.id} textValue={k.name}><span className="flex w-full items-center gap-2"><RiKey2Line className="size-4 text-foreground-icon-secondary" />{k.name}<span className="ml-auto text-caption-1-regular text-text-tertiary">{k.perTrade} SOL / trade</span></span></SelectItem>)}
          </Select>
          <div className="mt-3">
            <div className="mb-1 flex justify-between text-caption-1-regular text-text-secondary"><span>Daily limit used</span><span className="num">{num(key.used, 1)} / {key.daily} SOL</span></div>
            <Meter aria-label="Daily limit used" value={(key.used / key.daily) * 100} tone={key.used / key.daily > 0.8 ? 'warning' : 'accent'} variant="dashes" />
          </div>
          <div className="mt-4">
            <div className="mb-2 flex justify-between text-body-regular"><span className="text-text-secondary">Slippage</span><span className="num text-text-primary">{slip}% <span className="text-text-tertiary">· key max {key.slippage}%</span></span></div>
            <Slider aria-label="Slippage (%)" minValue={0.5} maxValue={Math.max(key.slippage, 20)} step={0.5} value={slip} onChange={v => setSlip(v as number)} />
          </div>
        </div>
      )}

      <div className="rounded-[20px] bg-app-tile px-4 py-2">
        <div className="divide-y divide-app-line">
          <Row k="You get" v={side === 'buy' ? `${num(out, 0)} ${sym}` : `${num(out, 3)} SOL`} />
          <Row k="Minimum" v={side === 'buy' ? `${num(out * (1 - slip / 100), 0)} ${sym}` : `${num(out * (1 - slip / 100), 3)} SOL`} />
          <Row k="Price impact" v={<span className={impact > 3 ? 'text-warn' : ''}>{impact.toFixed(2)}%</span>} />
          <Row k="Platform fee" v={`${feePct}% · ${demo.tier}`} />
          <Row k="Network fee" v={<span className="text-up">0 for you</span>} />
          <Row k="Route" v={sym === 'QBIT' ? 'pump.fun curve' : sym === 'POPCAT' ? 'PumpSwap' : 'Jupiter'} />
        </div>
      </div>

      {rule && !noKeys && (
        <div className="screen-in flex gap-2.5 rounded-2xl bg-warn-soft p-3 text-body-regular text-warn">
          <RiErrorWarningLine className="mt-0.5 size-5 shrink-0" />
          <span>{rule} <button onClick={() => go('keys')} className="underline underline-offset-2">Edit key</button></span>
        </div>
      )}

      <button disabled={blocked || noKeys}
        onClick={() => toast.success('Trade sent.', { description: `${side === 'buy' ? 'Buying' : 'Selling'} ${sym} with “${key.name}”.`, actions: [{ label: 'View transaction', onClick: () => window.open('https://solscan.io', '_blank') }] })}
        className={cx('flex h-16 items-center justify-center gap-2 rounded-full text-[18px] text-white transition-colors duration-150 disabled:cursor-not-allowed disabled:opacity-45',
          side === 'buy' ? 'bg-accent-500 hover:bg-accent-600' : 'bg-app-ink text-app-panel hover:opacity-90')}>
        <RiFlashlightLine className="size-5" />
        {demo.paused ? 'Trading is paused' : demo.viewOnly ? 'View only' : `${side === 'buy' ? 'Buy' : 'Sell'} ${sym}`}
      </button>
      <p className="flex items-center gap-1.5 text-caption-1-regular text-text-tertiary"><RiInformationLine className="size-4" />No signature per trade. The session key can trade but never withdraw.</p>
    </Tray>
  )
}

function TradesCard({ sym }: { sym: string }) {
  const rows = Array.from({ length: 6 }, (_, i) => ({ side: i % 3 === 1 ? 'Sell' : 'Buy', sol: [0.5, 1.2, 0.1, 2, 0.75, 0.3][i], who: ['7Hq3…', 'D9kx…', 'Fe21…', 'A8vM…', 'Lq7c…', 'pR4z…'][i], ago: `${[4, 11, 23, 41, 58, 72][i]}s` }))
  return (
    <Tray>
      <h2 className="mb-4 text-[22px] leading-7 text-text-primary">Trades · {sym}</h2>
      <ul className="rounded-[20px] bg-app-tile px-4">
        {rows.map((r, i) => (
          <li key={i} className="grid grid-cols-[56px_1fr_auto_44px] items-center gap-2 border-b border-app-line py-3 text-body-regular last:border-0">
            <span className={r.side === 'Buy' ? 'text-up' : 'text-down'}>{r.side}</span>
            <span className="num text-text-primary">{r.sol} SOL</span>
            <span className="font-mono text-caption-1-regular text-text-tertiary">{r.who}</span>
            <span className="num text-right text-text-tertiary">{r.ago}</span>
          </li>
        ))}
      </ul>
    </Tray>
  )
}

function PositionsMini({ onOpen }: { onOpen: (s: string) => void }) {
  const { demo } = useStore()
  return (
    <Tray>
      <h2 className="mb-4 text-[22px] leading-7 text-text-primary">Positions</h2>
      {demo.empty ? <div className="rounded-[20px] bg-app-tile"><Empty icon={RiKey2Line} title="No positions yet." /></div> : (
        <ul className="flex flex-col gap-2">
          {POSITIONS.map(p => (
            <li key={p.sym} className="flex flex-wrap items-center gap-3 rounded-[20px] bg-app-tile p-3">
              <button onClick={() => onOpen(p.sym)} className="flex min-w-0 flex-1 items-center gap-3 text-left">
                <TokenIcon sym={p.sym} size={40} />
                <span className="min-w-0">
                  <span className="block truncate text-headline-regular text-text-primary">{p.sym}</span>
                  <span className="num block text-body-regular text-text-secondary">{usd(p.value, 0)} · <span className={p.unreal >= 0 ? 'text-up' : 'text-down'}>{p.unreal >= 0 ? '+' : ''}{p.unreal}%</span> · realized {p.real ? usd(p.real, 0) : '—'}</span>
                </span>
              </button>
              <div className="flex gap-1.5">
                {[25, 50, 100].map(x => (
                  <button key={x} disabled={demo.paused} onClick={() => toast.success('Trade sent.', { description: `Selling ${x}% of ${p.sym}.` })} className="h-9 rounded-full bg-app-tray px-3 text-body-medium text-text-primary hover:bg-background-primary-hover disabled:opacity-40">{x}%</button>
                ))}
              </div>
            </li>
          ))}
        </ul>
      )}
    </Tray>
  )
}

export default function Trade() {
  const [q, setQ] = useState('')
  const [sym, setSym] = useState<string | null>('QBIT')
  const hits = q.length > 0 ? TOKENS.filter(t => (t.sym + t.name).toLowerCase().includes(q.toLowerCase()) || q.length > 30) : []
  return (
    <div className="screen-in">
      <PageHead title="Trade" sub="Memecoins on pump.fun, PumpSwap and Jupiter, signed by your session key."
        right={
          <div className="relative w-full lg:w-[440px]">
            <label className="flex h-14 items-center gap-3 rounded-full bg-app-pill px-5 shadow-xs focus-within:ring-2 focus-within:ring-border-focus-ring">
              <RiSearchLine className="size-5 text-foreground-icon-secondary" />
              <input value={q} onChange={e => setQ(e.target.value)} placeholder="Token address or search" aria-label="Token address or search" className="min-w-0 flex-1 bg-transparent text-headline-regular text-text-primary outline-none placeholder:text-text-placeholder" />
              {q && <button aria-label="Clear" onClick={() => setQ('')}><RiCloseLine className="size-5 text-foreground-icon-tertiary" /></button>}
            </label>
            {hits.length > 0 && (
              <ul className="screen-in absolute inset-x-0 top-16 z-30 rounded-3xl border border-border-button-default bg-app-panel p-2 shadow-lg">
                {(q.length > 30 ? TOKENS.slice(4, 5) : hits).map(t => (
                  <li key={t.sym}>
                    <button onClick={() => { setSym(t.sym); setQ('') }} className="flex w-full items-center gap-3 rounded-2xl p-2 text-left hover:bg-app-tray">
                      <TokenIcon sym={t.sym} size={36} />
                      <span className="min-w-0 flex-1"><span className="block truncate text-body-medium text-text-primary">{t.name}</span><span className="block text-caption-1-regular text-text-tertiary">${t.sym}</span></span>
                      <Tri v={t.ch24} />
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </div>
        } />
      <div className="rounded-t-[36px] bg-app-panel px-3 pb-6 pt-3 sm:px-4 sm:pt-4 lg:rounded-[36px]">
        {!sym ? (
          <Tray><div className="rounded-[20px] bg-app-tile"><Empty icon={RiSearchLine} title="Open a token" text="Paste a token address (CA) or search by name to open a token." /></div></Tray>
        ) : (
          <div className="grid gap-4 lg:grid-cols-[1fr_420px]">
            <div className="flex min-w-0 flex-col gap-4">
              <div className="flex items-center justify-between px-1">
                <button onClick={() => setSym(null)} className="text-body-medium text-text-secondary hover:text-text-primary">← Close token</button>
              </div>
              <TokenCard sym={sym} />
              {/* on phones the trade panel sits right under the token, not below the chart */}
              <div className="lg:hidden"><TradePanel sym={sym} /></div>
              <AreaChartCard key={sym} title={'$' + sym + ' market cap'} series={[{ key: 'mcap', label: 'Market cap', color: 'var(--color-accent-500)' }]} ranges={mcapSeries(sym)} defaultRange="1d" format={compactUsd} className="rounded-[28px]" />
              <div className="grid gap-4 xl:grid-cols-2">
                <PositionsMini onOpen={setSym} />
                <TradesCard sym={sym} />
              </div>
            </div>
            <div className="hidden lg:sticky lg:top-4 lg:block lg:self-start"><TradePanel sym={sym} /></div>
          </div>
        )}
      </div>
    </div>
  )
}
