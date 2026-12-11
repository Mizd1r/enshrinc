/* App frame: header nav, mobile tab bar, global banners, footer, auth frame. */
import { useEffect, useState, type ReactNode } from "react";
import {
  RiArrowDownSLine, RiArrowLeftRightLine, RiBookOpenLine, RiErrorWarningLine, RiEyeLine, RiGithubLine, RiHistoryLine, RiHome5Line, RiKey2Line, RiLogoutBoxRLine,
  RiMoonLine, RiMore2Fill, RiNotification3Line, RiPauseCircleLine, RiRefreshLine, RiRocket2Line, RiSearchLine, RiShieldKeyholeLine, RiSpyLine,
  RiStarSmileLine, RiSunLine, RiUserSharedLine, RiWifiOffLine, RiGlobalLine,
} from "@remixicon/react";
import { cx } from "@/utils/cx";
import { Dropdown, DropdownDivider, DropdownGroup, DropdownItem, DropdownPopover, DropdownTrigger } from "@/components/base/dropdown/dropdown";
import { Button } from "@/components/base/buttons/button";
import { Badge } from "@/components/base/badges/badge";
import { useAccount } from "../lib/account.tsx";
import { useWallet } from "../lib/wallet.tsx";
import { api, endAdminPreview, type Config, type HistoryEvent } from "../lib/api.ts";
import { go, useRoute, DOCS_URL, GITHUB_URL, verifyUrl, type Route } from "../lib/router.ts";
import { ago, short } from "../lib/format.ts";
import { eventTitle } from "../lib/events.ts";
import { Mark } from "./kit.tsx";
import { Logo } from "./frame.tsx";
import { isDark, setTheme } from "../lib/theme.ts";

type Nav = { id: Route; label: string; icon: typeof RiHome5Line };
export const NAV: Nav[] = [
  { id: "/", label: "Dashboard", icon: RiHome5Line },
  { id: "/trade", label: "Trade", icon: RiArrowLeftRightLine },
  { id: "/keys", label: "Keys", icon: RiKey2Line },
  { id: "/history", label: "History", icon: RiHistoryLine },
  { id: "/tier", label: "Tier", icon: RiStarSmileLine },
  { id: "/security", label: "Security", icon: RiShieldKeyholeLine },
];
const UPDATES: (Nav & { flag: string; text: string })[] = [
  { id: "/launch", flag: "launch", label: "Launch", icon: RiRocket2Line, text: "Launchpad where the dev can’t rug" },
  { id: "/lend", flag: "lend", label: "Lend your bag", icon: RiUserSharedLine, text: "Let a trader trade your bag" },
  { id: "/stealth", flag: "stealth", label: "Stealth", icon: RiSpyLine, text: "Trades from fresh sub-addresses" },
];
/** Hidden updates appear only when the API lists them as switched on (or in admin preview). */
export const updatesFor = (cfg: Config) => UPDATES.filter((u) => !!cfg.features[u.flag]);

/* ── theme ──────────────────────────────────────────────────────────────── */

function ThemePill() {
  const [dark, setDark] = useState(isDark);
  useEffect(() => { if (dark !== isDark()) setTheme(dark); }, [dark]);
  return (
    <div className="flex h-11 items-center gap-0.5 rounded-full bg-app-pill p-1 shadow-xs" role="group" aria-label="Theme">
      {[{ v: false, I: RiSunLine, l: "Light" }, { v: true, I: RiMoonLine, l: "Dark" }].map(({ v, I, l }) => (
        <button type="button" key={l} aria-label={`${l} theme`} aria-pressed={dark === v} onClick={() => setDark(v)}
          className={cx("grid size-9 place-items-center rounded-full outline-none transition-colors duration-150 focus-visible:ring-2 focus-visible:ring-border-focus-ring", dark === v ? "bg-app-tray text-foreground-icon-primary" : "text-foreground-icon-tertiary hover:text-foreground-icon-primary")}>
          <I className="size-[18px]" />
        </button>
      ))}
    </div>
  );
}

const roundBtn = "relative grid size-11 place-items-center rounded-full bg-app-pill text-foreground-icon-primary shadow-xs outline-none transition-colors duration-150 hover:bg-background-primary-hover focus-visible:ring-2 focus-visible:ring-border-focus-ring";

function UserChip() {
  const acc = useAccount();
  const w = useWallet();
  const [open, setOpen] = useState(false);
  const tier = w.me.tier.tier.name;
  return (
    <Dropdown isOpen={open} onOpenChange={setOpen}>
      <DropdownTrigger aria-label="Account" className="flex h-11 items-center gap-2 rounded-full bg-app-pill py-1 pl-1 pr-3 shadow-xs outline-none transition-colors duration-150 hover:bg-background-primary-hover focus-visible:ring-2 focus-visible:ring-border-focus-ring">
        <span className="grid size-9 place-items-center rounded-full bg-[radial-gradient(120%_120%_at_30%_20%,#a072fd,#5e25e4)] text-white"><Mark className="size-4" /></span>
        <span className="hidden max-w-[130px] text-left leading-tight sm:block">
          <span className="block truncate text-body-medium text-text-primary">{displayName(acc.label) ?? "Account"}</span>
          <span className="block text-caption-2-medium text-accent-600">{tier} tier</span>
        </span>
        <RiArrowDownSLine className={cx("size-4 text-foreground-icon-tertiary transition-transform duration-200", open && "rotate-180")} />
      </DropdownTrigger>
      <DropdownPopover aria-label="Account" className="w-64 p-2" placement="bottom end">
        <DropdownGroup label={acc.label ?? "Logged in"}>
          <DropdownItem onSelect={() => { setOpen(false); go("/tier"); }} className="px-2 py-1.5"><RiStarSmileLine className="size-5 text-foreground-icon-secondary" /><span className="text-body-medium text-text-primary">Tier · {tier}</span></DropdownItem>
          <DropdownItem onSelect={() => { setOpen(false); go("/security"); }} className="px-2 py-1.5"><RiShieldKeyholeLine className="size-5 text-foreground-icon-secondary" /><span className="text-body-medium text-text-primary">Security</span></DropdownItem>
          <DropdownItem onSelect={() => { setOpen(false); window.open(DOCS_URL, "_blank", "noopener"); }} className="px-2 py-1.5"><RiBookOpenLine className="size-5 text-foreground-icon-secondary" /><span className="text-body-medium text-text-primary">User guide</span></DropdownItem>
        </DropdownGroup>
        <div className="flex items-center justify-between px-2 py-1.5 xl:hidden"><span className="text-body-medium text-text-primary">Theme</span><ThemePill /></div>
        <DropdownDivider />
        <DropdownItem onSelect={() => { setOpen(false); void acc.logout(); }} className="px-2 py-1.5"><RiLogoutBoxRLine className="size-5 text-foreground-icon-secondary" /><span className="text-body-medium text-text-primary">Log out</span></DropdownItem>
      </DropdownPopover>
    </Dropdown>
  );
}

/** "alex@mail.com" → "Alex", "@alex" → "alex". */
export function displayName(label: string | null) {
  if (!label) return null;
  if (label.includes("@") && !label.startsWith("@")) { const n = label.split("@")[0].split(/[._+-]/)[0]; return n ? n[0].toUpperCase() + n.slice(1) : null; }
  return label;
}

function UpdatesMenu() {
  const w = useWallet();
  const route = useRoute();
  const [open, setOpen] = useState(false);
  const list = updatesFor(w.cfg);
  if (list.length === 0) return null;
  const active = list.some((u) => u.id === route);
  return (
    <Dropdown isOpen={open} onOpenChange={setOpen}>
      <DropdownTrigger aria-label="New updates" className={cx("flex h-11 items-center gap-1 rounded-full px-5 text-[17px] shadow-xs outline-none transition-colors duration-150 focus-visible:ring-2 focus-visible:ring-border-focus-ring", active ? "bg-app-ink text-app-panel" : "bg-app-pill text-text-primary hover:bg-background-primary-hover")}>
        New <RiArrowDownSLine className="size-4" />
      </DropdownTrigger>
      <DropdownPopover aria-label="New updates" className="w-80 p-2" placement="bottom start">
        <DropdownGroup label={w.cfg.preview ? "Updates · admin preview" : "Updates"}>
          {list.map((u) => (
            <DropdownItem key={u.id} onSelect={() => { setOpen(false); go(u.id); }} className="px-2 py-2">
              <u.icon className="size-5 shrink-0 text-accent-600" />
              <span className="min-w-0"><span className="block text-body-medium text-text-primary">{u.label}</span><span className="block text-caption-1-regular text-text-secondary">{u.text}</span></span>
            </DropdownItem>
          ))}
        </DropdownGroup>
      </DropdownPopover>
    </Dropdown>
  );
}

/* ── notifications: the newest wallet events since the last look ─────── */

const SEEN_KEY = "enshrinc.seenEvent";
function Notifications() {
  const w = useWallet();
  const [open, setOpen] = useState(false);
  const [items, setItems] = useState<HistoryEvent[] | null>(null);
  const [seen, setSeen] = useState<number>(() => { try { return Number(localStorage.getItem(SEEN_KEY) ?? 0); } catch { return 0; } });
  const v = w.vault?.address;
  useEffect(() => {
    if (!v) return;
    let live = true;
    const load = () => api.history(v, { limit: 6 }).then((r) => live && setItems(r.items), () => {});
    void load();
    const t = setInterval(() => document.visibilityState === "visible" && void load(), 30_000);
    return () => { live = false; clearInterval(t); };
  }, [v]);
  const fresh = (items ?? []).filter((e) => e.id > seen).length;
  const markSeen = () => { const top = Math.max(0, ...(items ?? []).map((e) => e.id)); setSeen(top); try { localStorage.setItem(SEEN_KEY, String(top)); } catch { /* storage blocked */ } };
  return (
    <Dropdown isOpen={open} onOpenChange={(o) => { setOpen(o); if (o) markSeen(); }}>
      <DropdownTrigger aria-label={fresh ? `Notifications: ${fresh} new` : "Notifications"} className={roundBtn}>
        <RiNotification3Line className="size-5" />
        {fresh > 0 && <span className="absolute right-2 top-2 grid size-4 place-items-center rounded-full bg-accent-500 text-[10px] font-semibold text-white ring-2 ring-app-ground">{fresh}</span>}
      </DropdownTrigger>
      <DropdownPopover aria-label="Notifications" className="w-80 p-2" placement="bottom end">
        <DropdownGroup label="Latest in your wallet">
          {!items ? <p className="px-2 py-3 text-body-regular text-text-secondary">Loading…</p> : items.length === 0 ? <p className="px-2 py-3 text-body-regular text-text-secondary">Nothing yet. Deposits, trades and key changes show up here.</p> : items.map((e) => (
            <DropdownItem key={e.id} onSelect={() => { setOpen(false); go("/history"); }} className="px-2 py-2">
              <span className={cx("size-2 shrink-0 rounded-full", e.ok ? "bg-up" : "bg-down")} />
              <span className="min-w-0 flex-1"><span className="block truncate text-body-medium text-text-primary">{eventTitle(e)}</span><span className="block text-caption-1-regular text-text-secondary">{ago(e.time)}</span></span>
            </DropdownItem>
          ))}
        </DropdownGroup>
        <DropdownDivider />
        <DropdownItem onSelect={() => { setOpen(false); go("/history"); }} className="px-2 py-1.5"><RiHistoryLine className="size-5 text-foreground-icon-secondary" /><span className="text-body-medium text-text-primary">All history</span></DropdownItem>
      </DropdownPopover>
    </Dropdown>
  );
}

export function Header() {
  const route = useRoute();
  return (
    <header className="flex items-center justify-between gap-4 px-4 pb-2 pt-4 sm:px-8 sm:pt-7">
      <div className="flex min-w-0 items-center gap-6 xl:gap-14">
        <Logo onClick={() => go("/")} />
        <nav className="hidden items-center gap-1.5 lg:flex" aria-label="Main">
          {NAV.map((n) => (
            <a key={n.id} href={n.id} onClick={(e) => { e.preventDefault(); go(n.id); }} aria-current={route === n.id ? "page" : undefined}
              // Tier and Security are also in the account menu: dropped below 2xl so the nav (+ New updates) never runs under the right-hand buttons
              className={cx(n.id === "/tier" || n.id === "/security" ? "hidden 2xl:grid" : "grid", "h-11 place-items-center rounded-full px-4 text-[17px] shadow-xs xl:px-5 outline-none transition-colors duration-150 focus-visible:ring-2 focus-visible:ring-border-focus-ring",
                route === n.id ? "bg-app-ink text-app-panel" : "bg-app-pill text-text-primary hover:bg-background-primary-hover")}>
              {n.label}
            </a>
          ))}
          <UpdatesMenu />
        </nav>
      </div>
      <div className="flex items-center gap-2 sm:gap-3">
        <button type="button" className={cx(roundBtn, "hidden sm:grid")} aria-label="Search token" onClick={() => { go("/trade"); setTimeout(() => document.getElementById("token-search")?.focus(), 50); }}><RiSearchLine className="size-5" /></button>
        <Notifications />
        <span className="hidden xl:block"><ThemePill /></span>
        <UserChip />
      </div>
    </header>
  );
}

export function MobileTabs() {
  const w = useWallet();
  const route = useRoute();
  const [open, setOpen] = useState(false);
  const tabs = NAV.slice(0, 4);
  const more = [...NAV.slice(4), ...updatesFor(w.cfg)];
  return (
    <nav aria-label="Sections" className="tabbar fixed inset-x-0 bottom-0 z-40 flex border-t border-app-line bg-app-panel/95 px-2 pb-[max(env(safe-area-inset-bottom),8px)] pt-2 backdrop-blur lg:hidden">
      {tabs.map((t) => (
        <a key={t.id} href={t.id} onClick={(e) => { e.preventDefault(); go(t.id); }} aria-current={route === t.id ? "page" : undefined}
          className={cx("flex flex-1 flex-col items-center gap-1 py-1 text-caption-2-medium outline-none", route === t.id ? "text-accent-600" : "text-text-tertiary")}>
          <t.icon className="size-6" />{t.label === "Dashboard" ? "Home" : t.label}
        </a>
      ))}
      <Dropdown isOpen={open} onOpenChange={setOpen}>
        <DropdownTrigger aria-label="More" className={cx("flex flex-1 flex-col items-center gap-1 py-1 text-caption-2-medium outline-none", more.some((m) => m.id === route) ? "text-accent-600" : "text-text-tertiary")}>
          <RiMore2Fill className="size-6" />More
        </DropdownTrigger>
        <DropdownPopover aria-label="More" className="w-64 p-2" placement="top end">
          {more.map((m) => (
            <DropdownItem key={m.id} onSelect={() => { setOpen(false); go(m.id); }} className="px-2 py-2">
              <m.icon className="size-5 text-foreground-icon-secondary" /><span className="text-body-medium text-text-primary">{m.label}</span>
              {"flag" in m && <Badge color="primary" className="ml-auto">New</Badge>}
            </DropdownItem>
          ))}
          <DropdownItem onSelect={() => { setOpen(false); window.open(DOCS_URL, "_blank", "noopener"); }} className="px-2 py-2"><RiBookOpenLine className="size-5 text-foreground-icon-secondary" /><span className="text-body-medium text-text-primary">User guide</span></DropdownItem>
        </DropdownPopover>
      </Dropdown>
    </nav>
  );
}

/* ── global state banners ─────────────────────────────────────────────── */

export function Banner({ tone, icon: I, children, action }: { tone: "accent" | "warn" | "down" | "neutral"; icon: typeof RiHome5Line; children: ReactNode; action?: ReactNode }) {
  return (
    <div role={tone === "down" ? "alert" : "status"} className={cx("screen-in flex flex-wrap items-center gap-3 rounded-2xl px-4 py-3 text-body-medium",
      tone === "accent" && "bg-accent-100 text-accent-800", tone === "warn" && "bg-warn-soft text-warn", tone === "down" && "bg-down-soft text-down", tone === "neutral" && "bg-app-tray text-text-secondary")}>
      <I className="size-5 shrink-0" />
      <span className="min-w-0 flex-1">{children}</span>
      {action}
    </div>
  );
}

export function Banners({ onRestore }: { onRestore(): void }) {
  const w = useWallet();
  const route = useRoute();
  const [retrying, setRetrying] = useState(false);
  const tradeish = route === "/trade" || route === "/keys" || route === "/" || route === "/launch";
  return (
    <div className="flex flex-col gap-2 empty:hidden">
      {w.cfg.network !== "mainnet-beta" && <Banner tone="neutral" icon={RiGlobalLine}>Network: {w.cfg.network}. Test funds only.</Banner>}
      {w.cfg.preview && (
        <Banner tone="neutral" icon={RiEyeLine} action={<Button size="small" variant="secondary" onClick={endAdminPreview}>Exit preview</Button>}>
          Admin preview: updates set to “admin only” are visible.
        </Banner>
      )}
      {w.offline && (
        <Banner tone="down" icon={RiWifiOffLine} action={<Button size="small" variant="secondary" leadingIcon={RiRefreshLine} disabled={retrying} onClick={() => { setRetrying(true); void w.reloadBalances().catch(() => {}).finally(() => setRetrying(false)); }}>{retrying ? "Retrying…" : "Retry"}</Button>}>
          Can’t reach the Enshrinc API. Balances may be out of date. Your funds are safe in the on-chain wallet.
        </Banner>
      )}
      {!w.key && (
        <Banner tone="accent" icon={RiErrorWarningLine} action={<Button size="small" onClick={onRestore}>Restore with 24 words</Button>}>
          View only: this device does not have your SHRINCS key. Balances and history work; sending and key changes need the key.
        </Banner>
      )}
      {w.cfg.pause.trading && tradeish && <Banner tone="warn" icon={RiPauseCircleLine}>Trading is paused by the operator. Withdrawals with your SHRINCS key still work.</Banner>}
      {w.cfg.pause.deposits && route === "/" && <Banner tone="warn" icon={RiPauseCircleLine}>Deposits are paused by the operator. Don’t send funds to the wallet until this message is gone.</Banner>}
    </div>
  );
}

export function Footer() {
  const w = useWallet();
  return (
    <footer className="flex flex-wrap items-center justify-between gap-3 px-4 pb-28 pt-6 text-caption-1-regular text-text-tertiary sm:px-8 lg:pb-8">
      <span>Enshrinc — the first SHRINCS platform on Solana</span>
      <span className="flex flex-wrap items-center gap-4">
        <a href={verifyUrl(w.cfg.programId)} target="_blank" rel="noopener noreferrer" className="hover:text-text-primary">Program {short(w.cfg.programId)} · verified build</a>
        <a href={DOCS_URL} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1.5 hover:text-text-primary"><RiBookOpenLine className="size-4" />User guide</a>
        <a href={GITHUB_URL} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1.5 hover:text-text-primary"><RiGithubLine className="size-4" />Source</a>
      </span>
    </footer>
  );
}

