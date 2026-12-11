/* History (spec 5.8): every operation, filter by session key and type, Load more. */
import { useState } from 'react'
import { RiExternalLinkLine, RiInboxLine } from '@remixicon/react'
import { cx } from '@/utils/cx'
import { Table, TableBody, TableCell, TableColumn, TableHeader, TableRow } from '@/components/base/table/table'
import { Select, SelectItem } from '@/components/base/select/select'
import { SegmentedControl, SegmentedControlItem } from '@/components/base/segmented-control/segmented-control'
import { Button } from '@/components/base/buttons/button'
import { Skeleton } from '@/components/base/skeleton/skeleton'
import { ACTIVITY, KEYS, useStore, type Activity } from '@/src/lib/store'
import { Empty, Tray } from '@/src/ui/kit'
import { KIND_ICON, KIND_TONE } from './home'
import { PageHead } from './trade'

const more: Activity[] = ACTIVITY.map((a, i) => ({ ...a, id: a.id + '-old', time: `${5 + i} days ago` }))

export default function History() {
  const { demo } = useStore()
  const [key, setKey] = useState('all')
  const [type, setType] = useState('all')
  const [page, setPage] = useState(1)
  const [loading, setLoading] = useState(false)
  const all = demo.empty ? [] : page > 1 ? [...ACTIVITY, ...more] : ACTIVITY
  const rows = all.filter(a => (key === 'all' || a.key === KEYS.find(k => k.id === key)?.name) && (type === 'all' || (type === 'trades' ? ['Buy', 'Sell'].includes(a.kind) : type === 'transfers' ? ['Deposit', 'Withdraw'].includes(a.kind) : a.kind.startsWith('Key'))))
  return (
    <div className="screen-in">
      <PageHead title="History" sub="Deposits, withdrawals, trades and key changes, each with its transaction." />
      <div className="rounded-t-[36px] bg-app-panel px-3 pb-6 pt-3 sm:px-4 sm:pt-4 lg:rounded-[36px]">
        <Tray>
          <div className="mb-4 flex flex-wrap items-center gap-3">
            <SegmentedControl aria-label="Type" selectedKeys={[type]} onSelectionChange={k => { const v = [...k][0]; if (v) setType(String(v)) }}>
              <SegmentedControlItem id="all">All</SegmentedControlItem>
              <SegmentedControlItem id="trades">Trades</SegmentedControlItem>
              <SegmentedControlItem id="transfers">Transfers</SegmentedControlItem>
              <SegmentedControlItem id="keys">Keys</SegmentedControlItem>
            </SegmentedControl>
            <Select aria-label="Filter by session key" selectedKey={key} onSelectionChange={k => setKey(String(k))} className="ml-auto" triggerClassName="min-w-48 rounded-full">
              <SelectItem id="all" textValue="All keys">All keys</SelectItem>
              {KEYS.map(k => <SelectItem key={k.id} id={k.id} textValue={k.name}>{k.name} key</SelectItem>)}
            </Select>
          </div>
          <div className="overflow-x-auto rounded-[20px] bg-app-tile">
            {rows.length === 0 ? <Empty icon={RiInboxLine} title="Nothing here yet." /> : (
              <Table aria-label="History" className="min-w-[760px]">
                <TableHeader>
                  <TableColumn id="op" isRowHeader>Operation</TableColumn>
                  <TableColumn id="amount">Amount</TableColumn>
                  <TableColumn id="key">Session key</TableColumn>
                  <TableColumn id="status">Status</TableColumn>
                  <TableColumn id="time">Time</TableColumn>
                  <TableColumn id="tx">Transaction</TableColumn>
                </TableHeader>
                <TableBody>
                  {rows.map(a => {
                    const I = KIND_ICON[a.kind]
                    return (
                      <TableRow key={a.id} id={a.id}>
                        <TableCell>
                          <span className="flex items-center gap-3">
                            <span className={cx('grid size-9 shrink-0 place-items-center rounded-full', KIND_TONE[a.kind])}><I className="size-[18px]" /></span>
                            <span className="text-body-medium text-text-primary">{a.kind}{a.token !== '—' ? ` ${a.token}` : ''}</span>
                          </span>
                        </TableCell>
                        <TableCell><span className="num text-text-primary">{demo.loading ? <Skeleton className="h-4 w-24" /> : a.amount}</span>{a.usd && <span className="num block text-caption-1-regular text-text-tertiary">{a.usd}</span>}</TableCell>
                        <TableCell>{a.key ? `${a.key}` : <span className="text-text-tertiary">SHRINCS</span>}</TableCell>
                        <TableCell><span className={cx('inline-flex items-center gap-1.5 rounded-full px-2 py-0.5 text-caption-1-semibold', a.status === 'Confirmed' ? 'bg-up-soft text-up' : a.status === 'Pending' ? 'bg-warn-soft text-warn' : 'bg-down-soft text-down')}><span className="size-1.5 rounded-full bg-current" />{a.status}</span></TableCell>
                        <TableCell><span className="text-text-secondary">{a.time}</span></TableCell>
                        <TableCell>{a.tx === '—' ? <span className="text-text-tertiary">—</span> : <a className="inline-flex items-center gap-1 font-mono text-accent-600 hover:text-accent-700" href="https://solscan.io" target="_blank" rel="noreferrer">{a.tx}<RiExternalLinkLine className="size-3.5" /></a>}</TableCell>
                      </TableRow>
                    )
                  })}
                </TableBody>
              </Table>
            )}
          </div>
          {rows.length > 0 && page === 1 && (
            <div className="mt-4 flex justify-center">
              <Button variant="secondary" className="h-11 rounded-full px-6" onClick={() => { setLoading(true); setTimeout(() => { setPage(2); setLoading(false) }, 700) }}>{loading ? 'Loading…' : 'Load more'}</Button>
            </div>
          )}
        </Tray>
      </div>
    </div>
  )
}
