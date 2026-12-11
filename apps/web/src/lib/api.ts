// Thin client over the documented internal API (docs/api). Every type here mirrors openapi.json.
export const API_URL = (import.meta.env.VITE_API_URL as string | undefined)?.replace(/\/$/, "") || "https://api.enshrinc.com";

export interface Tier { id: string; name: string; minUsd: number; maxSessionKeys: number; feeBps: number; features: Record<string, boolean> }
export interface Config {
  programId: string; relayer: string; network: string; version: string;
  token: { ca: string | null; symbol: string; priceUsd: number | null }; beta: boolean; tiers: Tier[];
  routes: { jupiter: boolean; pumpfun: boolean; pumpswap: boolean }; pause: { trading: boolean; deposits: boolean }; features: Record<string, unknown>;
  preview?: boolean;
}
export interface VaultRef { address: string; pubkey: string; guardian: string; depth: number; createdAt: string }
export interface Me {
  user: { id: number; wallet: string | null; wallets: string[] };
  vaults: VaultRef[];
  tier: { tier: Tier; beta: boolean; priceUsd: number | null; holdings: { amount: string; decimals: number; usd: number } | null; next: { tier: Tier; usdMissing: number } | null };
}
export interface StealthStatus {
  vault: string; on: boolean; allowed: boolean; tier: string; vaultFreeLamports: string; nextMoveAt: string | null;
  subWallets: { address: string; index: number; lamports: string; tokens: number; lastTradeAt: string | null }[];
}
export interface VaultInfo { address: string; nonce: string; nextLeaf: string; statefulLeft: number; depth: number; shape: number; pubkey: string; guardian: string; lamports: string; spendableLamports: string; rentReserveLamports: string }
export interface TokenBalance { mint: string; amount: string; decimals: number; uiAmount: number; tokenProgram: string; accounts: string[]; symbol: string | null; name: string | null; icon: string | null; priceUsd: number | null; usd: number | null }
export interface Balances { vault: VaultInfo; totalUsd: number; sol: { lamports: string; priceUsd: number | null; usd: number | null }; tokens: TokenBalance[] }
export interface RulesJson { mode: "any" | "allowlist"; routes: number; maxSlippageBps: number; perTradeLamports: string; dailyLamports: string; expiresAt: number; mints: string[] }
export interface Session { address: string; key: string; rules: RulesJson; expired: boolean; dailyLeftLamports: string; spentTodayLamports: string; volumeLamports: string; trades: number }
export interface HistoryEvent { id: number; kind: string; ok: boolean; signature: string; mint: string | null; amount: string | null; solAmount: string | null; side: string | null; fee: string | null; sessionKey: string | null; counterparty: string | null; error: string | null; slot: number | null; time: string }
export interface Position { mint: string; symbol: string | null; icon: string | null; decimals: number; amount: string; trades: number; costBasisLamports: number; valueLamports: number | null; realizedPnlLamports: number; unrealizedPnlLamports: number | null; feesLamports: number }
export interface TokenInfo {
  mint: string; name: string; symbol: string; decimals: number; icon: string | null; tokenProgram: string | null; priceUsd: number | null; mcapUsd: number | null;
  liquidityUsd: number | null; stage: "bonding_curve" | "graduated" | "amm" | "unknown"; launchpad: string | null; verified: boolean; priceChange24h: number | null;
  links: { website: string | null; twitter: string | null; telegram: string | null };
}
export type Candle = [number, number, number, number, number, number];
export interface TxToSign { id: string; message: string; signers: string[] }
export type ActionJson =
  | { kind: "withdraw_sol"; to: string; amount: string }
  | { kind: "withdraw_spl"; mint: string; to: string; amount: string; tokenProgram?: string }
  | { kind: "create_session" | "update_session"; key: string; rules: RulesJson }
  | { kind: "revoke_session"; key: string }
  | { kind: "create_mandate"; key: string; payout: string; amount: string; shareBps: number; rules: RulesJson; requestId?: string };
export interface Prepared { id: string; nonce: string; leaf: string | null; mode: "stateful" | "stateless"; message: string; domain: string }
export interface Quote { side: string; mint: string; inAmount: string; outAmount: string; minOut: string; priceImpactPct: number; route: string[]; feeBps: number; platformFeeLamports: string; expiresInSec: number }

export type OrderKind = "limit_buy" | "take_profit" | "stop_loss" | "trailing_stop";
export interface Order {
  id: string; vault: string; sessionKey: string; mint: string; kind: OrderKind; side: "buy" | "sell"; amount: string | null; sellBps: number | null;
  triggerPrice: number | null; trailBps: number | null; peakPrice: number | null; refPrice: number | null; stopPrice: number | null; slippageBps: number; groupId: string | null;
  status: "active" | "executing" | "filled" | "cancelled" | "failed" | "expired"; attempts: number; error: string | null; signature: string | null;
  fillPrice: number | null; inAmount: string | null; outAmount: string | null; expiresAt: string; createdAt: string;
}
export interface NewOrder {
  vault: string; sessionKey: string; mint: string; kind: OrderKind; amount?: string; sellBps?: number; triggerPrice?: number; triggerPct?: number; trailBps?: number;
  slippageBps: number; expiresInSec?: number; ocoWith?: string;
}

export interface LaunchEvent { signature: string; time: number | null; kind: "launch" | "buy" | "sell" | "withdraw" | "tighten" | "claim" | "other"; tokenDelta: string }
export interface PublicLaunch {
  mint: string; name: string | null; symbol: string | null; image: string | null; description: string;
  links: { website: string | null; twitter: string | null; telegram: string | null };
  devWallet: string; rules: { sellBpsPerDay: number; noWithdraw: boolean }; createdAt: number; createSignature: string | null;
  supply: string; devHolding: string; sold: { today: string; total: string; leftToday: string }; buybackBps: number | null;
  market: { venue: string; solReserves: string; tokenReserves: string } | null; pumpUrl: string; events: LaunchEvent[];
}
export interface MyLaunch { mint: string; name: string | null; symbol: string | null; image: string | null; createdAt: string; rules: { sellBps: number; noWithdraw: boolean } | null }
export interface LaunchQuote { createBudgetLamports: string; buyLamports: string; outAmount: string; minOut: string; feeBps: number; expiresInSec: number }

// ---------- Lend your bag ----------
export interface TraderRow { handle: string; bio: string; accepting: boolean; since: string; mandates: number; active: number; depositLamports: string; pnlLamports: string; pnlPct: number; volumeLamports: string; trades: number; maxDrawdownPct: number }
export interface PublicMandate { address: string; shareBps: number; depositLamports: string; pnlLamports: string; pnlPct: number; volumeLamports: string; trades: number; maxDrawdownPct: number; open: boolean; createdAt: string; closedAt: string | null }
export interface MyMandate extends PublicMandate { role: "owner" | "trader"; traderKey: string; payout: string; joined: boolean; expiresAt: number }
export interface TraderProfile { handle: string; bio: string; payout: string; public: boolean; accepting: boolean; createdAt: string }
export interface LendRequest { id: string; vault: string; trader: string; payout: string; amount: string; shareBps: number; rules: RulesJson; note: string; status: string; traderKey: string | null; mandate: string | null; createdAt: string; updatedAt: string }
export interface MandatePosition { mint: string; amount: string; decimals: number | null; liquidationLamports: string; tokenProgram: string }
export interface MandateView {
  address: string; role: "owner" | "trader"; vault: string | null; traderKey: string; payout: string; shareBps: number; depositLamports: string; rules: RulesJson; createdAt: string;
  open: boolean; closedAt: string | null; expired: boolean; joined: boolean; solEquityLamports: string; positions: MandatePosition[]; equityLamports: string; hwmLamports: string;
  paidLamports: string; dueLamports: string; pnlLamports: string; pnlPct: number; ownerPnlLamports: string; volumeLamports: string; trades: number; maxDrawdownPct: number;
  spentTodayLamports: string; series: { t: number; equity: string; paid: string }[];
}
export interface InvitePreview { address: string; shareBps: number; depositLamports: string; rules: RulesJson; joined: boolean; open: boolean; traderKey: string; payout: string; createdAt: string }

export class ApiError extends Error {
  status: number; code: string; rule?: string; details: Record<string, unknown>;
  constructor(status: number, body: any) {
    super(typeof body?.message === "string" ? body.message : `HTTP ${status}`);
    this.status = status; this.code = body?.error ?? "error"; this.rule = body?.rule; this.details = body ?? {};
  }
}

// Set by the admin panel (same origin) to show hidden updates in "admin only" mode. It grants
// nothing else; the server ignores unknown or expired values.
export const PREVIEW_KEY = "enshrinc.adminPreview";
export const adminPreview = () => { try { return localStorage.getItem(PREVIEW_KEY); } catch { return null; } };
export const endAdminPreview = () => { try { localStorage.removeItem(PREVIEW_KEY); } catch { /* storage blocked */ } location.reload(); };

export type TokenGetter = () => Promise<string | null>;
let authHeader: () => Promise<string | null> = async () => null;
export function setAuth(f: () => Promise<string | null>) { authHeader = f; }

async function call<T>(method: "GET" | "POST", path: string, body?: unknown, opts: { auth?: boolean; signal?: AbortSignal } = {}): Promise<T> {
  const headers: Record<string, string> = {};
  if (opts.auth !== false) { const h = await authHeader(); if (h) headers.authorization = h; }
  if (body !== undefined) headers["content-type"] = "application/json";
  const preview = adminPreview();
  if (preview) headers["x-enshrinc-preview"] = preview;
  let r: Response;
  try {
    r = await fetch(API_URL + path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body), signal: opts.signal });
  } catch (e) {
    if ((e as Error).name === "AbortError") throw e;
    throw new ApiError(0, { error: "network", message: "Cannot reach Enshrinc. Check your connection and try again." });
  }
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new ApiError(r.status, j);
  return j as T;
}
const q = (o: Record<string, string | number | undefined>) => {
  const s = new URLSearchParams(Object.entries(o).filter(([, v]) => v !== undefined).map(([k, v]) => [k, String(v)])).toString();
  return s ? `?${s}` : "";
};

/** Quantum Exposure Scanner report (hidden update, public). */
export interface ScanReport {
  address: string; kind: "wallet" | "enshrinc_vault" | "program" | "pda"; onCurve: boolean;
  usd: number | null; sol: number; firstSeen: number | null; daysPublic: number | null;
  txCount: number; txCountCapped: boolean; sampled: number; signedInSample: number; signed: number; signedExact: boolean;
  score: number; level: "none" | "low" | "moderate" | "high" | "very_high";
  factors: { id: "key" | "value" | "age" | "activity"; points: number; max: number }[];
  scannedAt: number; headline: string;
}

export const api = {
  config: () => call<Config>("GET", "/v1/config", undefined, { auth: false }),
  me: (fresh = false) => call<Me>("GET", `/v1/me${fresh ? "?fresh=1" : ""}`),
  createVault: (pubkey: string, guardian?: string) => call<{ address: string; created: boolean; signature?: string }>("POST", "/v1/vaults", { pubkey, ...(guardian ? { guardian } : {}) }),
  vault: (a: string) => call<VaultInfo>("GET", `/v1/vaults/${a}`),
  balances: (a: string) => call<Balances>("GET", `/v1/vaults/${a}/balances`),
  sessions: (a: string) => call<{ items: Session[] }>("GET", `/v1/vaults/${a}/sessions`),
  history: (a: string, o: { before?: number; limit?: number; kind?: string } = {}) => call<{ items: HistoryEvent[]; next: number | null }>("GET", `/v1/vaults/${a}/history${q(o)}`),
  positions: (a: string) => call<{ positions: Position[] }>("GET", `/v1/vaults/${a}/positions`),
  // a mandate (Lend your bag) is prepared through its own hidden route; execute is shared
  prepare: (vault: string, action: ActionJson, mode?: "stateful" | "stateless", minLeaf?: bigint) =>
    call<Prepared>("POST", action.kind === "create_mandate" ? "/v1/lend/prepare" : "/v1/actions/prepare", { vault, action, ...(mode ? { mode } : {}), ...(minLeaf !== undefined && !mode ? { minLeaf: minLeaf.toString() } : {}) }),
  execute: (id: string, signature: string) => call<{ status: "done" | "needs_guardian"; tx?: TxToSign; signature?: string }>("POST", "/v1/actions/execute", { id, signature }),
  revokeGuardian: (vault: string, key: string) => call<{ tx: TxToSign }>("POST", "/v1/sessions/revoke-guardian", { vault, key }),
  submit: (id: string, body: { signatures?: Record<string, string>; signedTx?: string }) => call<{ signature: string }>("POST", `/v1/tx/${id}/submit`, body),
  quote: (b: { vault: string; sessionKey: string; mint: string; side: "buy" | "sell"; amount: string; slippageBps: number }) => call<{ tx: TxToSign; quote: Quote }>("POST", "/v1/swap/quote", b),
  token: (mint: string, signal?: AbortSignal) => call<TokenInfo>("GET", `/v1/tokens/${mint}`, undefined, { auth: false, signal }),
  search: (s: string, signal?: AbortSignal) => call<{ items: TokenInfo[] }>("GET", `/v1/tokens/search${q({ q: s })}`, undefined, { auth: false, signal }),
  chart: (mint: string, range: string, signal?: AbortSignal) => call<{ pool: string | null; candles: Candle[] }>("GET", `/v1/tokens/${mint}/chart${q({ range })}`, undefined, { auth: false, signal }),
  prices: (mints: string[]) => call<{ prices: Record<string, number> }>("GET", `/v1/prices${q({ mints: mints.join(",") })}`, undefined, { auth: false }),
  tokenBuy: (lamports: string, slippageBps?: number) => call<{ transaction: string; outAmount: string; priceImpactPct: number }>("POST", "/v1/token/buy", { lamports, ...(slippageBps ? { slippageBps } : {}) }),
  launchMeta: (b: { name: string; symbol: string; description?: string; website?: string; twitter?: string; telegram?: string; image: string }) => call<{ uri: string; image: string }>("POST", "/v1/launch/metadata", b),
  launchQuote: (b: { vault: string; sessionKey: string; mint: string; name: string; symbol: string; uri: string; buyLamports: string; sellBps: number; noWithdraw: boolean; slippageBps: number }) => call<{ tx: TxToSign; quote: LaunchQuote }>("POST", "/v1/launch/quote", b),
  launchTighten: (b: { vault: string; mint: string; sellBps: number; noWithdraw: boolean }) => call<{ tx: TxToSign }>("POST", "/v1/launch/tighten", b),
  launchClaim: (vault: string) => call<{ signature: string; lamports: string }>("POST", "/v1/launch/claim", { vault }),
  myLaunches: (vault: string) => call<{ claimableLamports: string; items: MyLaunch[] }>("GET", `/v1/vaults/${vault}/launches`),
  publicLaunch: (mint: string) => call<PublicLaunch>("GET", `/v1/launch/${mint}`, undefined, { auth: false }),
  scan: (address: string, signal?: AbortSignal) => call<ScanReport>("GET", `/v1/scan/${address}`, undefined, { auth: false, signal }),
  tokenSend: (signedTx: string) => call<{ signature: string }>("POST", "/v1/token/send", { signedTx }),
  stealth: {
    status: (vault: string) => call<StealthStatus>("GET", `/v1/stealth/${vault}`),
    toggle: (vault: string, on: boolean) => call<{ tx: TxToSign }>("POST", "/v1/stealth/toggle", { vault, on }),
    gather: (vault: string) => call<{ signatures: string[] }>("POST", "/v1/stealth/gather", { vault }),
  },
  orders: {
    keys: (vault: string) => call<{ keys: { key: string; since: string }[] }>("GET", `/v1/orders/keys/${vault}`),
    trustKey: (vault: string, secret: string) => call<{ key: string }>("POST", "/v1/orders/keys", { vault, secret }),
    forgetKey: (vault: string, key: string) => call<{ ok: boolean }>("POST", "/v1/orders/keys/forget", { vault, key }),
    list: (vault: string, status: "active" | "done" = "active") => call<{ items: Order[] }>("GET", `/v1/orders/list/${vault}${q({ status })}`),
    create: (b: NewOrder) => call<Order>("POST", "/v1/orders", b),
    cancel: (id: string) => call<Order>("POST", `/v1/orders/${id}/cancel`),
  },
  tg: {
    links: (vault: string) => call<{ bot: string | null; chats: { key: string; username: string | null; since: string }[] }>("GET", `/v1/tg/links/${vault}`),
    link: (vault: string, sessionKey: string) => call<{ url: string; expiresInSec: number }>("POST", "/v1/tg/link", { vault, sessionKey }),
    unlink: (vault: string) => call<{ ok: boolean; removed: number }>("POST", "/v1/tg/unlink", { vault }),
  },
  lend: {
    traders: (sort?: string) => call<{ items: TraderRow[] }>("GET", `/v1/lend/traders${q({ sort })}`, undefined, { auth: false }),
    trader: (handle: string) => call<{ trader: TraderRow; mandates: PublicMandate[] }>("GET", `/v1/lend/traders/${encodeURIComponent(handle)}`, undefined, { auth: false }),
    profile: () => call<{ profile: TraderProfile | null; defaultPayout: string | null }>("GET", "/v1/lend/profile"),
    saveProfile: (b: { handle: string; bio: string; payout?: string; public: boolean; accepting: boolean }) => call<{ profile: TraderProfile }>("POST", "/v1/lend/profile", b),
    requests: () => call<{ outgoing: LendRequest[]; incoming: LendRequest[] }>("GET", "/v1/lend/requests"),
    request: (b: { vault: string; trader: string; amount: string; shareBps: number; rules: RulesJson; note?: string }) => call<{ request: LendRequest }>("POST", "/v1/lend/requests", b),
    answer: (id: string, b: { accept: boolean; key?: string }) => call<{ request: LendRequest }>("POST", `/v1/lend/requests/${id}`, b),
    mine: () => call<{ lent: MyMandate[]; trading: MyMandate[] }>("GET", "/v1/lend/mandates"),
    invite: (a: string) => call<InvitePreview>("GET", `/v1/lend/invite/${a}`, undefined, { auth: false }),
    mandate: (a: string) => call<MandateView>("GET", `/v1/lend/mandates/${a}`),
    history: (a: string) => call<{ items: HistoryEvent[] }>("GET", `/v1/lend/mandates/${a}/history`),
    claimMessage: (a: string) => call<{ message: string }>("GET", `/v1/lend/mandates/${a}/claim`),
    claim: (a: string, signature: string) => call<{ mandate: MandateView }>("POST", `/v1/lend/mandates/${a}/claim`, { signature }),
    quote: (a: string, b: { sessionKey: string; mint: string; side: "buy" | "sell"; amount: string; slippageBps: number }) => call<{ tx: TxToSign; quote: Quote }>("POST", `/v1/lend/mandates/${a}/quote`, b),
    settle: (a: string) => call<{ signature: string; paidLamports: string }>("POST", `/v1/lend/mandates/${a}/settle`),
    close: (a: string) => call<{ tx: TxToSign; positions: number }>("POST", `/v1/lend/mandates/${a}/close`),
    sweep: (a: string) => call<{ done: boolean }>("POST", `/v1/lend/mandates/${a}/sweep`),
  },
};

/** Human text for any API failure, with the rule name when a session key rule blocked a trade. */
export const RULE_TEXT: Record<string, string> = {
  per_trade_limit: "Above this key's per-trade limit",
  daily_limit: "Above what is left of this key's daily limit",
  token_not_allowed: "This token is not on the key's allowed list",
  slippage: "Slippage is above the key's maximum",
  expired: "This session key has expired",
  route_not_allowed: "This route (pump.fun / PumpSwap / Jupiter) is not allowed for this key",
  price_impact: "Price impact is too high for this key's slippage rule",
  launch_limit: "Your launch rules: daily sell limit for this coin reached",
  launch_locked: "Your launch rules: withdrawals of this coin are locked",
  loosen: "Launch rules can only be tightened",
  positions_open: "Sell every position first: the trader's share is paid only from realized profit",
  nothing_due: "Nothing is due: the mandate is not above its high-water mark",
  positions_full: "A mandate holds at most 8 tokens at once",
  closed: "This mandate is closed",
  not_accepting: "This trader is not taking requests",
  stealth_spread: "Your Stealth balance is spread over several addresses",
};
export function errorText(e: unknown): string {
  if (e instanceof ApiError) {
    if (e.code === "rule_violation" && e.rule) return `Blocked by key rule: ${RULE_TEXT[e.rule] ?? e.rule}. ${e.message}`;
    if (e.code === "tier_limit") return `${e.message} Hold more $ENSHRINC to unlock more keys, or revoke a key.`;
    if (e.code === "paused") return `${e.message} Withdrawals with your SHRINCS key are never paused.`;
    if (e.code === "unauthorized") return "Your login expired. Log in again.";
    return e.message;
  }
  const m = String((e as Error)?.message ?? e);
  if (/rejected|denied|cancel/i.test(m)) return "Cancelled in the wallet.";
  return m.split("\n")[0].slice(0, 240);
}
