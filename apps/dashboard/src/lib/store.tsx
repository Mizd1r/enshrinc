/* Demo state for the design prototype. Every number here is sample data that
   the real app (apps/web) replaces with API values; the shapes follow the
   coder's DASHBOARD-SPEC. */
import { createContext, useContext, useEffect, useState, type ReactNode } from 'react'

export type Route = 'home' | 'trade' | 'keys' | 'history' | 'tier' | 'security' | 'launch' | 'lend' | 'stealth' | 'login' | 'onboarding'
export const ROUTES: Route[] = ['home', 'trade', 'keys', 'history', 'tier', 'security', 'launch', 'lend', 'stealth', 'login', 'onboarding']

export type DemoState = {
  viewOnly: boolean   // no SHRINCS key on this device
  locked: boolean     // key present but locked (needs password)
  paused: boolean     // operator paused trading
  loading: boolean    // skeletons
  offline: boolean    // API unreachable
  admin: boolean      // admin preview banner
  beta: boolean       // token not launched yet
  empty: boolean      // brand-new wallet
  tier: 'Free' | 'Holder' | 'Pro'
}

const initial: DemoState = { viewOnly: false, locked: true, paused: false, loading: false, offline: false, admin: false, beta: false, empty: false, tier: 'Holder' }

type Ctx = { route: Route; go: (r: Route) => void; demo: DemoState; set: (p: Partial<DemoState>) => void }
const C = createContext<Ctx>(null!)

function readRoute(): Route {
  const r = location.hash.replace(/^#\/?/, '').split('?')[0] as Route
  return ROUTES.includes(r) ? r : 'home'
}

export function StoreProvider({ children }: { children: ReactNode }) {
  const [route, setRoute] = useState<Route>(readRoute())
  const [demo, setDemo] = useState<DemoState>(initial)
  useEffect(() => {
    const on = () => { setRoute(readRoute()); window.scrollTo({ top: 0 }) }
    window.addEventListener('hashchange', on)
    return () => window.removeEventListener('hashchange', on)
  }, [])
  return (
    <C.Provider value={{ route, go: r => { location.hash = `/${r}` }, demo, set: p => setDemo(d => ({ ...d, ...p })) }}>
      {children}
    </C.Provider>
  )
}
export const useStore = () => useContext(C)

/* ── sample data ─────────────────────────────────────────────────────────── */

export const WALLET = {
  address: '7Hq3NvKx2pT9eRuWm4cZsLbF8yA1dGjE5oQiV6nXwP2k',
  shrincsPub: 'a1f0c9e2…7b44d0',
  program: 'HQgoVyoAXh8VRtiNAJ1Q6n6vP3EEL8eZTqrDsjbXYHGT',
  guardian: '9xQe…Lp2V',
  email: 'alex@enshrinc.app',
  name: 'Alex',
  leavesUsed: 17,
}

export type Token = { sym: string; name: string; amount: number; price: number; ch24: number; color: string; icon?: string; spark: number[] }
const walk = (seed: number, n = 28, drift = 0) => {
  let v = 50, out: number[] = []
  for (let i = 0; i < n; i++) { seed = (seed * 9301 + 49297) % 233280; v += (seed / 233280 - 0.5 + drift) * 9; out.push(Math.max(5, v)) }
  return out
}
export const TOKENS: Token[] = [
  { sym: 'SOL', name: 'Solana', amount: 412.38, price: 168.75, ch24: 3.2, color: '#9945ff', icon: '/tokens/sol.svg', spark: walk(3, 28, 0.08) },
  { sym: 'USDC', icon: '/tokens/usdc.svg', name: 'USD Coin', amount: 12840.5, price: 1, ch24: 0.01, color: '#2775ca', spark: walk(7, 28, 0) },
  { sym: 'JUP', icon: '/tokens/jup.svg', name: 'Jupiter', amount: 8120, price: 0.92, ch24: 5.1, color: '#19c39c', spark: walk(11, 28, 0.06) },
  { sym: 'WIF', icon: '/tokens/wif.svg', name: 'dogwifhat', amount: 2410, price: 2.31, ch24: -2.4, color: '#c58a4b', spark: walk(17, 28, -0.07) },
  { sym: 'QBIT', name: 'Quantum Cat (very long community name)', amount: 1250000, price: 0.00412, ch24: 18.6, color: '#ec4899', spark: walk(23, 28, 0.12) },
  { sym: 'POPCAT', icon: '/tokens/popcat.svg', name: 'Popcat', amount: 3900, price: 0.61, ch24: -6.8, color: '#f59e0b', spark: walk(31, 28, -0.1) },
  { sym: 'LATTICE', name: 'Lattice', amount: 88000, price: 0.0291, ch24: 7.7, color: '#06b6d4', spark: walk(41, 28, 0.05) },
]
export const totalUsd = () => TOKENS.reduce((s, t) => s + t.amount * t.price, 0)

export type Activity = { id: string; kind: 'Deposit' | 'Withdraw' | 'Buy' | 'Sell' | 'Key created' | 'Key revoked'; token: string; amount: string; usd?: string; key?: string; status: 'Confirmed' | 'Pending' | 'Failed'; time: string; tx: string }
export const ACTIVITY: Activity[] = [
  { id: 'a1', kind: 'Buy', token: 'QBIT', amount: '+250,000 QBIT', usd: '1.2 SOL', key: 'Degen', status: 'Confirmed', time: '2 min ago', tx: '4xK…9aQ' },
  { id: 'a2', kind: 'Deposit', token: 'SOL', amount: '+50 SOL', usd: '$8,437', status: 'Confirmed', time: '18 min ago', tx: '2bH…v1L' },
  { id: 'a3', kind: 'Sell', token: 'WIF', amount: '−800 WIF', usd: '+11.02 SOL', key: 'Degen', status: 'Confirmed', time: '1 h ago', tx: 'Pq8…z3M' },
  { id: 'a4', kind: 'Key created', token: '—', amount: 'Safe · SOL↔USDC', key: 'Safe', status: 'Confirmed', time: '3 h ago', tx: '9Lr…cX2' },
  { id: 'a5', kind: 'Withdraw', token: 'USDC', amount: '−2,000 USDC', usd: '$2,000', status: 'Confirmed', time: 'Yesterday', tx: 'Hn4…7Tw' },
  { id: 'a6', kind: 'Buy', token: 'JUP', amount: '+3,000 JUP', usd: '16.3 SOL', key: 'Safe', status: 'Pending', time: 'Yesterday', tx: 'Ze1…q9P' },
  { id: 'a7', kind: 'Key revoked', token: '—', amount: 'Old phone', status: 'Confirmed', time: '3 days ago', tx: 'Wm6…a0R' },
  { id: 'a8', kind: 'Sell', token: 'QBIT', amount: '−90,000 QBIT', usd: 'failed: slippage', key: 'Degen', status: 'Failed', time: '4 days ago', tx: '—' },
]

export type Position = { sym: string; value: number; unreal: number; real: number; spark: number[] }
export const POSITIONS: Position[] = [
  { sym: 'QBIT', value: 5150, unreal: 18.4, real: 320, spark: TOKENS[4].spark },
  { sym: 'JUP', value: 7470, unreal: 6.2, real: 0, spark: TOKENS[2].spark },
  { sym: 'WIF', value: 5567, unreal: -4.1, real: 1210, spark: TOKENS[3].spark },
  { sym: 'POPCAT', value: 2379, unreal: -12.3, real: 0, spark: TOKENS[5].spark },
  { sym: 'LATTICE', value: 2561, unreal: 22.9, real: 410, spark: TOKENS[6].spark },
]

export type Key = { id: string; name: string; preset: 'Safe' | 'Degen' | 'Custom'; tokens: string; routes: string[]; perTrade: number; daily: number; used: number; slippage: number; expires: string; pub: string; active: boolean }
export const KEYS: Key[] = [
  { id: 'k1', name: 'Degen', preset: 'Degen', tokens: 'Any token', routes: ['pump.fun', 'PumpSwap', 'Jupiter'], perTrade: 2, daily: 10, used: 6.4, slippage: 15, expires: '23 h', pub: 'Dg3n…7kQ2', active: true },
  { id: 'k2', name: 'Safe', preset: 'Safe', tokens: 'Only listed tokens: SOL, USDC', routes: ['Jupiter'], perTrade: 50, daily: 200, used: 16.3, slippage: 1, expires: '6 d', pub: 'SaF3…Wq91', active: true },
]

export const TIERS = [
  { name: 'Free', need: '—', keys: 1, fee: '1%', lend: false, stealth: false },
  { name: 'Holder', need: '≈ $200', keys: 3, fee: '0.75%', lend: true, stealth: false },
  { name: 'Pro', need: '≈ $2,000', keys: 10, fee: '0.5%', lend: true, stealth: true },
] as const
