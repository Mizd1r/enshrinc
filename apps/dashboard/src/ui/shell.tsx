import { useEffect, useState, type ReactNode } from 'react'
import {
  RiArrowDownSLine, RiArrowLeftRightLine, RiErrorWarningLine, RiEyeLine, RiGithubLine, RiHistoryLine, RiHome5Line, RiKey2Line, RiLogoutBoxRLine,
  RiMoonLine, RiMore2Fill, RiNotification3Line, RiPauseCircleLine, RiRefreshLine, RiRocket2Line, RiSearchLine, RiShieldKeyholeLine, RiSpyLine,
  RiStarSmileLine, RiSunLine, RiUserSharedLine, RiCloseLine, RiWifiOffLine,
} from '@remixicon/react'
import { cx } from '@/utils/cx'
import { Dropdown, DropdownDivider, DropdownGroup, DropdownItem, DropdownPopover, DropdownTrigger } from '@/components/base/dropdown/dropdown'
import { Button } from '@/components/base/buttons/button'
import { Badge } from '@/components/base/badges/badge'
import { toast } from '@/components/base/toast/toast'
import { useStore, WALLET, type Route } from '@/src/lib/store'
import { Mark } from './kit'

export const NAV: { id: Route; label: string; icon: typeof RiHome5Line }[] = [
  { id: 'home', label: 'Dashboard', icon: RiHome5Line },
  { id: 'trade', label: 'Trade', icon: RiArrowLeftRightLine },
  { id: 'keys', label: 'Keys', icon: RiKey2Line },
  { id: 'history', label: 'History', icon: RiHistoryLine },
  { id: 'tier', label: 'Tier', icon: RiStarSmileLine },
  { id: 'security', label: 'Security', icon: RiShieldKeyholeLine },
]
export const UPDATES: { id: Route; label: string; icon: typeof RiHome5Line; text: string }[] = [
  { id: 'launch', label: 'Launch', icon: RiRocket2Line, text: 'Launchpad where the dev can’t rug' },
  { id: 'lend', label: 'Lend your bag', icon: RiUserSharedLine, text: 'Let a trader trade your bag' },
  { id: 'stealth', label: 'Stealth', icon: RiSpyLine, text: 'Trades from fresh sub-addresses' },
]

function ThemePill() {
  const [dark, setDark] = useState(() => document.documentElement.classList.contains('dark'))
  useEffect(() => { document.documentElement.classList.toggle('dark', dark) }, [dark])
  return (
    <div className="flex h-11 items-center gap-0.5 rounded-full bg-app-pill p-1 shadow-xs" role="group" aria-label="Theme">
      {[{ v: false, I: RiSunLine, l: 'Light' }, { v: true, I: RiMoonLine, l: 'Dark' }].map(({ v, I, l }) => (
        <button key={l} aria-label={l} aria-pressed={dark === v} onClick={() => setDark(v)}
          className={cx('grid size-9 place-items-center rounded-full outline-none transition-colors duration-150 focus-visible:ring-2 focus-visible:ring-border-focus-ring', dark === v ? 'bg-app-tray text-foreground-icon-primary' : 'text-foreground-icon-tertiary hover:text-foreground-icon-primary')}>
          <I className="size-[18px]" />
        </button>
      ))}
    </div>
  )
}

const roundBtn = 'relative grid size-11 place-items-center rounded-full bg-app-pill text-foreground-icon-primary shadow-xs outline-none transition-colors duration-150 hover:bg-background-primary-hover focus-visible:ring-2 focus-visible:ring-border-focus-ring'

function UserChip() {
  const { demo, go } = useStore()
  const [open, setOpen] = useState(false)
  return (
    <Dropdown isOpen={open} onOpenChange={setOpen}>
      <DropdownTrigger aria-label="Account" className="flex h-11 items-center gap-2 rounded-full bg-app-pill py-1 pl-1 pr-3 shadow-xs outline-none transition-colors duration-150 hover:bg-background-primary-hover focus-visible:ring-2 focus-visible:ring-border-focus-ring">
        <span className="grid size-9 place-items-center rounded-full bg-[radial-gradient(120%_120%_at_30%_20%,#a072fd,#5e25e4)] text-white"><Mark className="size-4" /></span>
        <span className="hidden text-left leading-tight sm:block">
          <span className="block text-body-medium text-text-primary">{WALLET.name}</span>
          <span className="block text-caption-2-medium text-accent-600">{demo.tier} tier</span>
        </span>
        <RiArrowDownSLine className={cx('size-4 text-foreground-icon-tertiary transition-transform duration-200', open && 'rotate-180')} />
      </DropdownTrigger>
      <DropdownPopover aria-label="Account" className="w-64 p-2" placement="bottom end">
        <DropdownGroup label={WALLET.email}>
          <DropdownItem onSelect={() => { setOpen(false); go('tier') }} className="px-2 py-1.5"><RiStarSmileLine className="size-5 text-foreground-icon-secondary" /><span className="text-body-medium text-text-primary">Tier · {demo.tier}</span></DropdownItem>
          <DropdownItem onSelect={() => { setOpen(false); go('security') }} className="px-2 py-1.5"><RiShieldKeyholeLine className="size-5 text-foreground-icon-secondary" /><span className="text-body-medium text-text-primary">Security</span></DropdownItem>
        </DropdownGroup>
        <DropdownDivider />
        <DropdownItem onSelect={() => { setOpen(false); go('login') }} className="px-2 py-1.5"><RiLogoutBoxRLine className="size-5 text-foreground-icon-secondary" /><span className="text-body-medium text-text-primary">Log out</span></DropdownItem>
      </DropdownPopover>
    </Dropdown>
  )
}

function UpdatesMenu({ compact }: { compact?: boolean }) {
  const { route, go } = useStore()
  const [open, setOpen] = useState(false)
  const active = UPDATES.some(u => u.id === route)
  return (
    <Dropdown isOpen={open} onOpenChange={setOpen}>
      <DropdownTrigger aria-label="Upcoming updates" className={cx(compact ? 'flex flex-1 flex-col items-center gap-1 py-1 text-caption-2-medium' : 'flex h-11 items-center gap-1 rounded-full px-5 text-[17px] shadow-xs', 'outline-none transition-colors duration-150 focus-visible:ring-2 focus-visible:ring-border-focus-ring',
        !compact && (active ? 'bg-app-ink text-app-panel' : 'bg-app-pill text-text-primary hover:bg-background-primary-hover'), compact && (active ? 'text-accent-600' : 'text-text-tertiary'))}>
        {compact ? <><RiMore2Fill className="size-6" />More</> : <>Soon <RiArrowDownSLine className="size-4" /></>}
      </DropdownTrigger>
      <DropdownPopover aria-label="Upcoming updates" className="w-80 p-2" placement={compact ? 'top end' : 'bottom start'}>
        <DropdownGroup label="Upcoming updates · design preview">
          {UPDATES.map(u => (
            <DropdownItem key={u.id} onSelect={() => { setOpen(false); go(u.id) }} className="px-2 py-2">
              <u.icon className="size-5 shrink-0 text-accent-600" />
              <span className="min-w-0">
                <span className="block text-body-medium text-text-primary">{u.label}</span>
                <span className="block text-caption-1-regular text-text-secondary">{u.text}</span>
              </span>
            </DropdownItem>
          ))}
        </DropdownGroup>
      </DropdownPopover>
    </Dropdown>
  )
}

export function Header() {
  const { route, go } = useStore()
  return (
    <header className="flex items-center justify-between gap-4 px-4 pb-2 pt-4 sm:px-8 sm:pt-7">
      <div className="flex items-center gap-8 xl:gap-14">
        <a href="#/home" className="flex items-center gap-2.5 text-app-ink" aria-label="Enshrinc">
          <Mark className="size-7 text-accent-500" />
          <span className="font-display text-[22px] font-semibold tracking-[-0.01em] sm:text-[26px]">Enshrinc</span>
        </a>
        <nav className="hidden items-center gap-1.5 lg:flex" aria-label="Main">
          {NAV.map(n => (
            <button key={n.id} onClick={() => go(n.id)} aria-current={route === n.id ? 'page' : undefined}
              className={cx('h-11 rounded-full px-5 text-[17px] shadow-xs outline-none transition-colors duration-150 focus-visible:ring-2 focus-visible:ring-border-focus-ring',
                route === n.id ? 'bg-app-ink text-app-panel' : 'bg-app-pill text-text-primary hover:bg-background-primary-hover')}>
              {n.label}
            </button>
          ))}
          <UpdatesMenu />
        </nav>
      </div>
      <div className="flex items-center gap-2 sm:gap-3">
        <button className={cx(roundBtn, 'hidden sm:grid')} aria-label="Search token" onClick={() => go('trade')}><RiSearchLine className="size-5" /></button>
        <button className={roundBtn} aria-label="Notifications" onClick={() => toast.success('+0.5 SOL received', { description: 'Deposit from 3fTk…9wQe landed in your vault.' })}>
          <RiNotification3Line className="size-5" />
          <span className="absolute right-2 top-2 grid size-4 place-items-center rounded-full bg-accent-500 text-[10px] font-semibold text-white ring-2 ring-app-ground">2</span>
        </button>
        <span className="hidden md:block"><ThemePill /></span>
        <UserChip />
      </div>
    </header>
  )
}

export function MobileTabs() {
  const { route, go } = useStore()
  const tabs = NAV.slice(0, 4)
  return (
    <nav aria-label="Main" className="fixed inset-x-0 bottom-0 z-40 flex border-t border-app-line bg-app-panel/95 px-2 pb-[max(env(safe-area-inset-bottom),8px)] pt-2 backdrop-blur lg:hidden">
      {tabs.map(t => (
        <button key={t.id} onClick={() => go(t.id)} aria-current={route === t.id ? 'page' : undefined}
          className={cx('flex flex-1 flex-col items-center gap-1 py-1 text-caption-2-medium outline-none', route === t.id ? 'text-accent-600' : 'text-text-tertiary')}>
          <t.icon className="size-6" />{t.label === 'Dashboard' ? 'Home' : t.label}
        </button>
      ))}
      <MoreTab />
    </nav>
  )
}

function MoreTab() {
  const { route, go } = useStore()
  const [open, setOpen] = useState(false)
  const more = [...NAV.slice(4), ...UPDATES]
  return (
    <Dropdown isOpen={open} onOpenChange={setOpen}>
      <DropdownTrigger aria-label="More" className={cx('flex flex-1 flex-col items-center gap-1 py-1 text-caption-2-medium outline-none', more.some(m => m.id === route) ? 'text-accent-600' : 'text-text-tertiary')}>
        <RiMore2Fill className="size-6" />More
      </DropdownTrigger>
      <DropdownPopover aria-label="More" className="w-64 p-2" placement="top end">
        {more.map(m => (
          <DropdownItem key={m.id} onSelect={() => { setOpen(false); go(m.id) }} className="px-2 py-2">
            <m.icon className="size-5 text-foreground-icon-secondary" /><span className="text-body-medium text-text-primary">{m.label}</span>
            {UPDATES.some(u => u.id === m.id) && <Badge color="primary" className="ml-auto">Soon</Badge>}
          </DropdownItem>
        ))}
      </DropdownPopover>
    </Dropdown>
  )
}

/* ── global state banners (spec 5.11) ─────────────────────────────────── */

function Banner({ tone, icon: I, children, action }: { tone: 'accent' | 'warn' | 'down' | 'neutral'; icon: typeof RiHome5Line; children: ReactNode; action?: ReactNode }) {
  return (
    <div className={cx('screen-in flex flex-wrap items-center gap-3 rounded-2xl px-4 py-3 text-body-medium',
      tone === 'accent' && 'bg-accent-100 text-accent-800', tone === 'warn' && 'bg-warn-soft text-warn', tone === 'down' && 'bg-down-soft text-down', tone === 'neutral' && 'bg-app-tray text-text-secondary')}>
      <I className="size-5 shrink-0" />
      <span className="min-w-0 flex-1">{children}</span>
      {action}
    </div>
  )
}

export function Banners() {
  const { demo, set, go, route } = useStore()
  const tradeish = route === 'trade' || route === 'keys' || route === 'home'
  return (
    <div className="flex flex-col gap-2 empty:hidden">
      {demo.admin && (
        <Banner tone="neutral" icon={RiEyeLine} action={<Button size="small" variant="secondary" onClick={() => set({ admin: false })}>Exit preview</Button>}>
          Admin preview: updates set to “admin only” are visible.
        </Banner>
      )}
      {demo.offline && (
        <Banner tone="down" icon={RiWifiOffLine} action={<Button size="small" variant="secondary" leadingIcon={RiRefreshLine} onClick={() => { set({ offline: false }); toast.success('Back online') }}>Retry</Button>}>
          Can’t reach the Enshrinc API. Balances may be out of date. Your funds are safe in the on-chain vault.
        </Banner>
      )}
      {demo.viewOnly && (
        <Banner tone="accent" icon={RiErrorWarningLine} action={<div className="flex gap-2"><Button size="small" onClick={() => go('onboarding')}>Restore with 24 words</Button><Button size="small" variant="secondary" onClick={() => toast.info('Viewing balances without signing')}>View balances without signing</Button></div>}>
          View only: this device does not have your SHRINCS key.
        </Banner>
      )}
      {demo.paused && tradeish && (
        <Banner tone="warn" icon={RiPauseCircleLine}>
          Trading is paused by the operator. Withdrawals with your SHRINCS key still work.
        </Banner>
      )}
    </div>
  )
}

export function Footer() {
  return (
    <footer className="flex flex-wrap items-center justify-between gap-3 px-4 pb-28 pt-6 text-caption-1-regular text-text-tertiary sm:px-8 lg:pb-8">
      <span>Enshrinc — the first SHRINCS platform on Solana</span>
      <a href="https://github.com/Mizd1r/enshrinc" target="_blank" rel="noreferrer" className="inline-flex items-center gap-1.5 hover:text-text-primary"><RiGithubLine className="size-4" />Source</a>
    </footer>
  )
}

/* ── design-review panel: flip global states without a backend ─────────── */

export function ReviewPanel() {
  const { demo, set, go } = useStore()
  const [open, setOpen] = useState(false)
  const toggles: [keyof typeof demo, string][] = [
    ['viewOnly', 'View only (no key)'], ['locked', 'Key locked'], ['paused', 'Trading paused'], ['loading', 'Loading skeletons'],
    ['offline', 'API offline'], ['admin', 'Admin preview'], ['beta', 'Token beta (no CA)'], ['empty', 'Empty wallet'],
  ]
  return (
    <div className="fixed bottom-24 left-4 z-50 lg:bottom-5">
      {open && (
        <div className="screen-in mb-2 w-64 rounded-2xl border border-border-button-default bg-app-panel p-3 shadow-lg">
          <div className="mb-2 flex items-center justify-between">
            <p className="text-caption-1-semibold text-text-primary">Design states</p>
            <button aria-label="Close" onClick={() => setOpen(false)}><RiCloseLine className="size-4 text-foreground-icon-tertiary" /></button>
          </div>
          {toggles.map(([k, l]) => (
            <label key={k} className="flex cursor-pointer items-center justify-between py-1 text-body-2-regular text-text-secondary">
              {l}
              <input type="checkbox" className="accent-[#7c42fa]" checked={demo[k] as boolean} onChange={e => set({ [k]: e.target.checked } as never)} />
            </label>
          ))}
          <div className="mt-2 flex gap-1">
            {(['Free', 'Holder', 'Pro'] as const).map(t => (
              <button key={t} onClick={() => set({ tier: t })} className={cx('flex-1 rounded-lg py-1 text-caption-1-medium', demo.tier === t ? 'bg-accent-500 text-white' : 'bg-app-tray text-text-secondary')}>{t}</button>
            ))}
          </div>
          <div className="mt-2 grid grid-cols-2 gap-1">
            <button onClick={() => go('login')} className="rounded-lg bg-app-tray py-1 text-caption-1-medium text-text-secondary">Login</button>
            <button onClick={() => go('onboarding')} className="rounded-lg bg-app-tray py-1 text-caption-1-medium text-text-secondary">Onboarding</button>
          </div>
        </div>
      )}
      <button onClick={() => setOpen(o => !o)} aria-label="Design states" className="flex h-10 items-center gap-2 rounded-full bg-app-ink px-4 text-caption-1-semibold text-app-panel shadow-lg">
        <span className="size-2 rounded-full bg-accent-400" /><span className="hidden sm:inline">Design states</span>
      </button>
    </div>
  )
}
