// Enshrinc admin panel. Everything here changes runtime settings through /api; the panel cannot
// move user funds (there is no such instruction for the admin key in the program).
import { useCallback, useEffect, useState, type ReactNode } from "react";
import { api, AdminError, setLoggedOutHandler, PREVIEW_KEY } from "./api.ts";
import { sol, n, short, when, toLamports, solscan } from "./format.ts";

type Flag = "off" | "admin" | "on";
interface Tier { id: string; name: string; minUsd: number; maxSessionKeys: number; feeBps: number; features: Record<string, boolean> }
interface Settings {
  token: { ca: string | null; symbol: string }; beta: { defaultTier: string }; tiers: Tier[];
  relayer: { dailyBudgetLamports: number; perUserDailyTx: number; perSessionDailyTx: number; perIpPerMinute: number; vaultCreatesPerUserPerDay: number; priorityMicroLamports: number; lowBalanceAlertLamports: number; jitoTipLamports: number };
  routes: { jupiter: boolean; pumpfun: boolean; pumpswap: boolean }; pause: { trading: boolean; deposits: boolean };
  features: { launch: Flag; lend: Flag; stealth: Flag; orders: Flag; scanner: Flag; tgbot: Flag }; swap: { maxQuoteAgeSec: number; maxPriceImpactPct: number }; launch: { buybackPct: number };
  alerts: { telegramBotToken: string; telegramChatId: string; webhookUrl: string; errorsPer10Min: number; txFailuresPer10Min: number };
}
interface Chain {
  rpc: { ok: boolean; slot: number | null; latencyMs: number };
  relayer: { address: string; balanceLamports: number | null; lowBalanceAlertLamports: number; spentTodayLamports: number; dailyBudgetLamports: number; matchesOnchain: boolean | null };
  onchain: { error?: string; initialized?: boolean; paused?: boolean; admin?: string; treasury?: string; relayer?: string; treasuryBalanceLamports?: number | null; serverHoldsAdminKey?: boolean };
  adminKey: string | null; programId: string;
}
interface Alert { id: number; key: string; level: "warn" | "critical"; message: string; opened_at: string; resolved_at?: string | null; notified: boolean }
interface LendStats { open: number; total: number; equityLamports: string; paidLamports: string; traders: number }
interface Overview { settings: Settings; chain: Chain; alerts: Alert[]; features: string[]; telegramFromEnv: boolean; lend: LendStats | null }

const TABS = [
  ["overview", "Обзор"], ["token", "Токен и тиры"], ["relayer", "Релеер и маршруты"], ["features", "Скрытые обновления"],
  ["users", "Пользователи"], ["monitor", "Мониторинг"], ["alerts", "Алерты"], ["audit", "Журнал"], ["security", "Пароль"],
] as const;
type Tab = (typeof TABS)[number][0];
const FEATURE_INFO: Record<string, [string, string]> = {
  launch: ["Enshrinc Launch", "Лаунчпад: дев запускает монету на pump.fun из Enshrinc-кошелька, правила продаж нельзя ослабить."],
  lend: ["Lend your bag", "Маркетплейс трейдеров: владелец отдаёт сессионный ключ трейдеру с долей от прибыли."],
  stealth: ["Stealth", "Сделки с ротируемых под-кошельков, чтобы трейдера было труднее отследить."],
  orders: ["Limit / TP / SL", "Отложенные ордера: limit buy, take-profit, stop-loss, trailing stop. Исполняет релеер сессионным ключом, который пользователь доверил серверу."],
  scanner: ["Quantum Exposure Scanner", "Публичная страница app.enshrinc.com/scan без логина: отчёт по любому адресу Solana, score, карточка для X."],
  tgbot: ["Telegram-бот", "Торговля из Telegram сессионным ключом, доверенным серверу (как у ордеров). Вывести средства бот не может. В режиме «Только админ» ссылку Connect Telegram видят только админы."],
};
const FLAG_LABEL: Record<Flag, string> = { off: "Выключено", admin: "Только админ", on: "Для всех" };

const tabFromHash = (): Tab => (TABS.some(([t]) => t === location.hash.slice(1)) ? (location.hash.slice(1) as Tab) : "overview");

export default function App() {
  const [state, setState] = useState<"checking" | "out" | "in">("checking");
  const [preview, setPreview] = useState<string | null>(null);
  useEffect(() => {
    setLoggedOutHandler(() => setState("out"));
    api("GET", "session").then((s) => { setPreview(s.preview); setState("in"); }).catch(() => setState("out"));
  }, []);
  if (state === "checking") return <div className="splash">Enshrinc admin</div>;
  if (state === "out") return <Login onIn={(p) => { setPreview(p); setState("in"); }} />;
  return <Shell preview={preview} onOut={() => setState("out")} />;
}

function Login({ onIn }: { onIn(preview: string): void }) {
  const [pw, setPw] = useState("");
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true); setErr(null);
    try { const r = await api("POST", "login", { password: pw }); onIn(r.preview); }
    catch (x) { setErr((x as Error).message); setPw(""); }
    finally { setBusy(false); }
  };
  return (
    <div className="login">
      <form className="card" onSubmit={submit}>
        <h1>Enshrinc admin</h1>
        <label className="field"><span>Пароль</span>
          <input type="password" autoComplete="current-password" autoFocus value={pw} onChange={(e) => setPw(e.target.value)} />
        </label>
        {err && <p className="error" role="alert">{err}</p>}
        <button className="btn primary" disabled={!pw || busy}>{busy ? "Проверяю…" : "Войти"}</button>
        <p className="muted small">После 5 неверных попыток вход с этого адреса блокируется на 15 минут.</p>
      </form>
    </div>
  );
}

function Shell({ preview, onOut }: { preview: string | null; onOut(): void }) {
  const [tab, setTab] = useState<Tab>(tabFromHash);
  const [ov, setOv] = useState<Overview | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [toast, setToast] = useState<string | null>(null);
  const load = useCallback(() => api<Overview>("GET", "overview").then((o) => { setOv(o); setErr(null); }).catch((e) => setErr(e.message)), []);
  useEffect(() => { load(); const t = setInterval(load, 30_000); return () => clearInterval(t); }, [load]);
  useEffect(() => { const f = () => setTab(tabFromHash()); window.addEventListener("hashchange", f); return () => window.removeEventListener("hashchange", f); }, []);
  useEffect(() => { if (toast) { const t = setTimeout(() => setToast(null), 3500); return () => clearTimeout(t); } }, [toast]);

  const save = async (key: keyof Settings, value: unknown, note = "Сохранено") => {
    const r = await api("POST", `settings/${key}`, { value });
    setOv((o) => (o ? { ...o, settings: r.settings } : o));
    // launch share / CA also go on chain: say what happened there
    const oc = r.onchain as { signature?: string; skipped?: string; error?: string } | undefined;
    setToast(oc ? `${note}. Ончейн: ${oc.signature ? "записано" : oc.error ? `ошибка: ${oc.error}` : oc.skipped}` : note);
  };
  const logout = async () => { await api("POST", "logout").catch(() => {}); localStorage.removeItem(PREVIEW_KEY); onOut(); };
  const paused = ov && (ov.settings.pause.trading || ov.settings.pause.deposits || ov.chain.onchain.paused);

  return (
    <div className="shell">
      <aside className="side">
        <div className="side-top">
          <div className="brand">Enshrinc <span>admin</span></div>
          <button className="btn ghost sm" onClick={logout}>Выйти</button>
        </div>
        <nav>
          {TABS.map(([t, label]) => (
            <a key={t} href={`#${t}`} className={tab === t ? "on" : ""} aria-current={tab === t ? "page" : undefined}>
              {label}{t === "alerts" && ov && ov.alerts.length > 0 && <span className="dot" aria-label={`${ov.alerts.length} открытых`}>{ov.alerts.length}</span>}
            </a>
          ))}
        </nav>
      </aside>
      <main>
        {paused && <div className="banner bad">Аварийная пауза включена: новые кошельки и сессионная торговля остановлены. Вывод через SHRINCS работает.</div>}
        {err && <div className="banner warn">{err}</div>}
        {!ov ? <p className="muted">Загрузка…</p> : (
          <>
            {tab === "overview" && <OverviewTab ov={ov} reload={load} setToast={setToast} />}
            {tab === "token" && <TokenTab s={ov.settings} save={save} />}
            {tab === "relayer" && <RelayerTab ov={ov} save={save} />}
            {tab === "features" && <FeaturesTab s={ov.settings} save={save} preview={preview} lend={ov.lend} />}
            {tab === "users" && <UsersTab s={ov.settings} setToast={setToast} />}
            {tab === "monitor" && <MonitorTab />}
            {tab === "alerts" && <AlertsTab ov={ov} save={save} setToast={setToast} />}
            {tab === "audit" && <AuditTab />}
            {tab === "security" && <SecurityTab onOut={onOut} />}
          </>
        )}
      </main>
      {toast && <div className="toast" role="status">{toast}</div>}
    </div>
  );
}

// ---------------- shared bits ----------------
function Card({ title, children, actions }: { title?: string; children: ReactNode; actions?: ReactNode }) {
  return <section className="card">{(title || actions) && <div className="card-head">{title && <h2>{title}</h2>}{actions}</div>}{children}</section>;
}
function Stat({ label, value, sub, tone }: { label: string; value: ReactNode; sub?: ReactNode; tone?: "ok" | "warn" | "bad" }) {
  return <div className={`stat ${tone ?? ""}`}><div className="label">{label}</div><div className="value">{value}</div>{sub && <div className="sub">{sub}</div>}</div>;
}
function Num({ label, value, onChange, hint, step = "any", suffix }: { label: string; value: string; onChange(v: string): void; hint?: string; step?: string; suffix?: string }) {
  return (
    <label className="field"><span>{label}</span>
      <div className="with-suffix"><input inputMode="decimal" value={value} step={step} onChange={(e) => onChange(e.target.value)} />{suffix && <em>{suffix}</em>}</div>
      {hint && <small>{hint}</small>}
    </label>
  );
}
function Toggle({ label, checked, onChange, hint }: { label: string; checked: boolean; onChange(v: boolean): void; hint?: string }) {
  return (
    <label className="toggle"><input type="checkbox" role="switch" checked={checked} onChange={(e) => onChange(e.target.checked)} />
      <span className="track" aria-hidden /><span><b>{label}</b>{hint && <small>{hint}</small>}</span>
    </label>
  );
}
/** Save button with its own busy/error state. */
function SaveBar({ onSave, dirty = true, label = "Сохранить" }: { onSave(): Promise<void>; dirty?: boolean; label?: string }) {
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  return (
    <div className="savebar">
      {err && <span className="error" role="alert">{err}</span>}
      <button className="btn primary" disabled={busy || !dirty} onClick={async () => { setBusy(true); setErr(null); try { await onSave(); } catch (e) { setErr((e as Error).message); } finally { setBusy(false); } }}>
        {busy ? "Сохраняю…" : label}
      </button>
    </div>
  );
}
const int = (s: string) => (/^\d+$/.test(s.trim()) ? Number(s) : NaN);
type Save = (key: keyof Settings, value: unknown, note?: string) => Promise<void>;

// ---------------- overview + emergency ----------------
function OverviewTab({ ov, reload, setToast }: { ov: Overview; reload(): void; setToast(s: string): void }) {
  const { chain: c, settings: s } = ov;
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<string | null>(null);
  const allPaused = s.pause.trading && s.pause.deposits;
  const relLow = c.relayer.balanceLamports !== null && c.relayer.balanceLamports < c.relayer.lowBalanceAlertLamports;
  const pause = async (on: boolean) => {
    if (on && !confirm("Включить аварийную паузу? Новые кошельки и торговля по сессионным ключам остановятся сразу. Вывод через SHRINCS продолжит работать.")) return;
    setBusy(true); setResult(null);
    try {
      const r = await api("POST", "pause", { trading: on, deposits: on, onchain: on });
      const oc = r.onchain.signature ? `в сети: транзакция ${short(r.onchain.signature, 6)}` : r.onchain.error ? `в сети: ошибка — ${r.onchain.error}` : `в сети: ${r.onchain.skipped}`;
      setResult(`${on ? "Пауза включена" : "Пауза снята"}; ${oc}`);
      setToast(on ? "Пауза включена" : "Пауза снята");
      reload();
    } catch (e) { setResult((e as Error).message); } finally { setBusy(false); }
  };
  const partial = async (k: "trading" | "deposits", v: boolean) => { await api("POST", "pause", { ...s.pause, [k]: v }); reload(); };
  return (
    <div className="page">
      <h1>Обзор</h1>
      <div className="stats">
        <Stat label="Solana RPC" value={c.rpc.ok ? "работает" : "не отвечает"} sub={c.rpc.ok ? `слот ${n(c.rpc.slot)}, ${c.rpc.latencyMs} мс` : undefined} tone={c.rpc.ok ? "ok" : "bad"} />
        <Stat label="Баланс релеера" value={sol(c.relayer.balanceLamports, 3)} sub={`алерт ниже ${sol(c.relayer.lowBalanceAlertLamports, 2)}`} tone={relLow ? "bad" : "ok"} />
        <Stat label="Релеер потратил сегодня" value={sol(c.relayer.spentTodayLamports, 4)} sub={`бюджет ${sol(c.relayer.dailyBudgetLamports, 2)}`} tone={c.relayer.spentTodayLamports > 0.8 * c.relayer.dailyBudgetLamports ? "warn" : undefined} />
        <Stat label="Казна" value={sol(c.onchain.treasuryBalanceLamports ?? null, 3)} sub={c.onchain.treasury ? <a href={solscan("account", c.onchain.treasury)} target="_blank" rel="noreferrer noopener">{short(c.onchain.treasury)}</a> : "—"} />
      </div>

      <Card title="Аварийный режим">
        <p>Одна кнопка останавливает <b>новые кошельки</b> и <b>торговлю по сессионным ключам</b> — и в нашем API, и в самой программе (ончейн-флаг паузы). <b>Вывод через SHRINCS не останавливается никогда</b>: в программе у вывода нет проверки паузы.</p>
        <div className="row">
          {allPaused || c.onchain.paused
            ? <button className="btn primary big" disabled={busy} onClick={() => pause(false)}>{busy ? "…" : "Снять аварийную паузу"}</button>
            : <button className="btn danger big" disabled={busy} onClick={() => pause(true)}>{busy ? "…" : "Аварийная пауза"}</button>}
          <span className="muted small">В сети: {c.onchain.initialized === false ? "программа не инициализирована" : c.onchain.error ? c.onchain.error : c.onchain.paused ? "на паузе" : "работает"}
            {c.onchain.initialized && !c.onchain.serverHoldsAdminKey && " · ключ админа программы не на этом сервере: ончейн-пауза недоступна из панели"}</span>
        </div>
        {result && <p className="note">{result}</p>}
        <details><summary>Тонкая настройка (только в API, без ончейн-флага)</summary>
          <Toggle label="Торговля по сессионным ключам на паузе" checked={s.pause.trading} onChange={(v) => partial("trading", v)} />
          <Toggle label="Создание новых кошельков на паузе" checked={s.pause.deposits} onChange={(v) => partial("deposits", v)} hint="Депозит на существующий кошелёк — обычный перевод, его остановить нельзя и не нужно." />
        </details>
      </Card>

      <Card title={`Открытые алерты (${ov.alerts.length})`}>
        {ov.alerts.length === 0 ? <p className="muted">Всё спокойно.</p> : <ul className="alerts">{ov.alerts.map((a) => <AlertRow key={a.id} a={a} />)}</ul>}
      </Card>

      <Card title="Программа">
        <dl className="kv">
          <dt>Program ID</dt><dd className="mono">{c.programId}</dd>
          <dt>Админ в сети</dt><dd className="mono">{c.onchain.admin ?? "—"} {c.onchain.serverHoldsAdminKey ? <span className="tag ok">ключ на сервере</span> : null}</dd>
          <dt>Релеер</dt><dd className="mono">{c.relayer.address} {c.relayer.matchesOnchain === false && <span className="tag bad">не совпадает с программой</span>}</dd>
          <dt>Токен (CA)</dt><dd className="mono">{s.token.ca ?? <span className="muted">пусто — режим беты</span>}</dd>
        </dl>
      </Card>
    </div>
  );
}
function AlertRow({ a }: { a: Alert }) {
  return (
    <li className={`alert ${a.level}`}>
      <b>{a.level === "critical" ? "Критично" : "Внимание"}</b> {a.message}
      <span className="muted small"> · {when(a.opened_at)}{a.resolved_at ? ` → решено ${when(a.resolved_at)}` : ""}{a.notified ? " · отправлено" : ""}</span>
    </li>
  );
}

// ---------------- token + tiers ----------------
function TokenTab({ s, save }: { s: Settings; save: Save }) {
  const [ca, setCa] = useState(s.token.ca ?? "");
  const [symbol, setSymbol] = useState(s.token.symbol);
  const [def, setDef] = useState(s.beta.defaultTier);
  const [tiers, setTiers] = useState<Tier[]>(structuredClone(s.tiers));
  const features = ["launch", "lend", "stealth"];
  const upd = (i: number, p: Partial<Tier>) => setTiers((t) => t.map((x, j) => (j === i ? { ...x, ...p } : x)));
  const saveTiers = async () => {
    for (const t of tiers) if (!Number.isFinite(t.minUsd) || !Number.isInteger(t.maxSessionKeys) || !Number.isInteger(t.feeBps)) throw new Error(`Тир «${t.name}»: проверьте числа`);
    await save("tiers", tiers, "Тиры сохранены");
  };
  return (
    <div className="page">
      <h1>Токен и тиры</h1>
      <Card title="$ENSHRINC (CA)">
        <p className="muted">Пока поле пустое — режим беты: цены и покупки нет, тир у всех по умолчанию (ниже) или назначенный вручную в «Пользователях». Вставили адрес — сразу включаются цена, покупка и тиры по балансу, без передеплоя. Подходит любой адрес минта, не обязательно на …pump.</p>
        <div className="grid2">
          <label className="field"><span>Адрес токена (CA)</span><input className="mono" value={ca} placeholder="пусто = бета" onChange={(e) => setCa(e.target.value.trim())} spellCheck={false} /></label>
          <label className="field"><span>Тикер</span><input value={symbol} onChange={(e) => setSymbol(e.target.value.trim())} /></label>
        </div>
        <SaveBar dirty={ca !== (s.token.ca ?? "") || symbol !== s.token.symbol} onSave={() => save("token", { ca: ca || null, symbol }, ca ? "CA сохранён: тиры по балансу включены" : "CA очищен: режим беты")} />
      </Card>
      <Card title="Тир по умолчанию в бете">
        <div className="row">
          <select value={def} onChange={(e) => setDef(e.target.value)} aria-label="Тир по умолчанию">{s.tiers.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}</select>
          <SaveBar dirty={def !== s.beta.defaultTier} onSave={() => save("beta", { defaultTier: def })} />
        </div>
      </Card>
      <Card title="Тиры">
        <p className="muted small">Порог — стоимость $ENSHRINC на кошельке Privy в долларах по текущей цене. Комиссия — с каждой сделки, не больше 1% (потолок зашит в программе).</p>
        <div className="scroll">
          <table className="edit">
            <thead><tr><th>ID</th><th>Название</th><th>Порог, $</th><th>Ключей</th><th>Комиссия, %</th>{features.map((f) => <th key={f}>{FEATURE_INFO[f][0]}</th>)}<th /></tr></thead>
            <tbody>
              {tiers.map((t, i) => (
                <tr key={i}>
                  <td><input className="mono xs" value={t.id} onChange={(e) => upd(i, { id: e.target.value.toLowerCase() })} aria-label="ID" /></td>
                  <td><input value={t.name} onChange={(e) => upd(i, { name: e.target.value })} aria-label="Название" /></td>
                  <td><input className="xs" inputMode="decimal" value={String(t.minUsd)} onChange={(e) => upd(i, { minUsd: Number(e.target.value.replace(",", ".")) })} aria-label="Порог" /></td>
                  <td><input className="xs" inputMode="numeric" value={String(t.maxSessionKeys)} onChange={(e) => upd(i, { maxSessionKeys: int(e.target.value) })} aria-label="Ключей" /></td>
                  <td><input className="xs" inputMode="decimal" value={String(t.feeBps / 100)} onChange={(e) => upd(i, { feeBps: Math.round(Number(e.target.value.replace(",", ".")) * 100) })} aria-label="Комиссия" /></td>
                  {features.map((f) => <td key={f} className="center"><input type="checkbox" checked={!!t.features[f]} onChange={(e) => upd(i, { features: { ...t.features, [f]: e.target.checked } })} aria-label={`${t.name}: ${f}`} /></td>)}
                  <td><button className="btn ghost sm" disabled={tiers.length < 2} onClick={() => setTiers((x) => x.filter((_, j) => j !== i))}>Удалить</button></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <div className="row between">
          <button className="btn ghost sm" onClick={() => setTiers((x) => [...x, { id: `tier${x.length + 1}`, name: "New", minUsd: 10000, maxSessionKeys: 10, feeBps: 50, features: {} }])}>+ Тир</button>
          <SaveBar dirty={JSON.stringify(tiers) !== JSON.stringify(s.tiers)} onSave={saveTiers} />
        </div>
      </Card>
    </div>
  );
}

// ---------------- relayer + routes ----------------
function RelayerTab({ ov, save }: { ov: Overview; save: Save }) {
  const s = ov.settings, c = ov.chain;
  const [r, setR] = useState({
    budget: String(s.relayer.dailyBudgetLamports / 1e9), perUser: String(s.relayer.perUserDailyTx), perSession: String(s.relayer.perSessionDailyTx), perIp: String(s.relayer.perIpPerMinute),
    creates: String(s.relayer.vaultCreatesPerUserPerDay), priority: String(s.relayer.priorityMicroLamports), low: String(s.relayer.lowBalanceAlertLamports / 1e9), jito: String((s.relayer.jitoTipLamports ?? 0) / 1e9),
  });
  const [sw, setSw] = useState({ age: String(s.swap.maxQuoteAgeSec), impact: String(s.swap.maxPriceImpactPct) });
  const set = (k: keyof typeof r) => (v: string) => setR((x) => ({ ...x, [k]: v }));
  const saveRelayer = async () => {
    const v = { dailyBudgetLamports: toLamports(r.budget), perUserDailyTx: int(r.perUser), perSessionDailyTx: int(r.perSession), perIpPerMinute: int(r.perIp), vaultCreatesPerUserPerDay: int(r.creates), priorityMicroLamports: int(r.priority), lowBalanceAlertLamports: toLamports(r.low), jitoTipLamports: toLamports(r.jito) };
    if (Object.values(v).some((x) => x === null || Number.isNaN(x))) throw new Error("Проверьте числа: только целые неотрицательные (SOL — с точкой)");
    await save("relayer", v, "Лимиты релеера сохранены");
  };
  return (
    <div className="page">
      <h1>Релеер и маршруты</h1>
      <Card title="Релеер">
        <p className="muted small">Релеер платит сетевые комиссии за пользователей. Он не может двигать их деньги: программа проверяет каждую сделку сама. Пополнять — обычным переводом SOL на адрес ниже.</p>
        <div className="stats">
          <Stat label="Адрес" value={<span className="mono small">{short(c.relayer.address, 6)}</span>} sub={<a href={solscan("account", c.relayer.address)} target="_blank" rel="noreferrer noopener">Solscan</a>} />
          <Stat label="Баланс" value={sol(c.relayer.balanceLamports, 4)} tone={c.relayer.balanceLamports !== null && c.relayer.balanceLamports < c.relayer.lowBalanceAlertLamports ? "bad" : "ok"} />
          <Stat label="Потрачено сегодня" value={sol(c.relayer.spentTodayLamports, 4)} sub={`из ${sol(c.relayer.dailyBudgetLamports, 2)}`} />
        </div>
        <h3>Защита от спама</h3>
        <div className="grid3">
          <Num label="Бюджет релеера в сутки" suffix="SOL" value={r.budget} onChange={set("budget")} hint="Сверх него новые транзакции ждут следующего дня (UTC)" />
          <Num label="Транзакций на пользователя в сутки" value={r.perUser} onChange={set("perUser")} />
          <Num label="Сделок на один ключ в сутки" value={r.perSession} onChange={set("perSession")} />
          <Num label="Запросов к API с одного IP в минуту" value={r.perIp} onChange={set("perIp")} hint="Не меньше 10" />
          <Num label="Новых кошельков на пользователя в сутки" value={r.creates} onChange={set("creates")} />
          <Num label="Приоритетная комиссия" suffix="µlamports/CU" value={r.priority} onChange={set("priority")} />
          <Num label="Jito-чаевые за сделку" suffix="SOL" value={r.jito} onChange={set("jito")} hint="Сделки уходят через Jito, мимо публичной очереди (защита от сэндвичей). Платит релеер. 0 — выкл; иначе 0.000001–0.01" />
          <Num label="Алерт, когда баланс ниже" suffix="SOL" value={r.low} onChange={set("low")} />
        </div>
        <SaveBar onSave={saveRelayer} />
      </Card>
      <Card title="Разрешённые маршруты свопов">
        <Toggle label="Jupiter" checked={s.routes.jupiter} onChange={(v) => save("routes", { ...s.routes, jupiter: v })} hint="Агрегатор: любые токены с ликвидностью" />
        <Toggle label="pump.fun (кривая)" checked={s.routes.pumpfun} onChange={(v) => save("routes", { ...s.routes, pumpfun: v })} hint="Прямые сделки на кривой pump.fun" />
        <Toggle label="PumpSwap" checked={s.routes.pumpswap} onChange={(v) => save("routes", { ...s.routes, pumpswap: v })} hint="Пулы после миграции с pump.fun" />
      </Card>
      <Card title="Защита свопов">
        <div className="grid2">
          <Num label="Котировка действительна" suffix="сек" value={sw.age} onChange={(v) => setSw((x) => ({ ...x, age: v }))} hint="5–120" />
          <Num label="Максимальное влияние на цену" suffix="%" value={sw.impact} onChange={(v) => setSw((x) => ({ ...x, impact: v }))} />
        </div>
        <SaveBar onSave={() => save("swap", { maxQuoteAgeSec: int(sw.age), maxPriceImpactPct: Number(sw.impact.replace(",", ".")) })} />
      </Card>
    </div>
  );
}

// ---------------- hidden updates ----------------
function FeaturesTab({ s, save, preview, lend }: { s: Settings; save: Save; preview: string | null; lend: LendStats | null }) {
  const [buyback, setBuyback] = useState(String(s.launch.buybackPct));
  const openPreview = () => { if (preview) localStorage.setItem(PREVIEW_KEY, preview); window.open("/", "_blank", "noopener"); };
  return (
    <div className="page">
      <h1>Скрытые обновления</h1>
      <p className="muted">Выключенное обновление не видно нигде: ни в интерфейсе, ни в API. «Только админ» — видно только в браузере, где вы открыли приложение кнопкой ниже (пока вы залогинены здесь).</p>
      {(["launch", "lend", "stealth", "orders", "scanner", "tgbot"] as const).map((f) => (
        <Card key={f} title={FEATURE_INFO[f][0]}>
          <p className="muted small">{FEATURE_INFO[f][1]}</p>
          <div className="seg" role="radiogroup" aria-label={FEATURE_INFO[f][0]}>
            {(["off", "admin", "on"] as Flag[]).map((v) => (
              <button key={v} role="radio" aria-checked={s.features[f] === v} className={s.features[f] === v ? `on ${v}` : ""}
                onClick={() => (v === "on" && !confirm(`Включить «${FEATURE_INFO[f][0]}» для всех пользователей?`) ? undefined : save("features", { ...s.features, [f]: v }, `${FEATURE_INFO[f][0]}: ${FLAG_LABEL[v]}`))}>
                {FLAG_LABEL[v]}
              </button>
            ))}
          </div>
          {f === "launch" && (
            <div className="row top-gap">
              <Num label="Доля creator fees на выкуп и сжигание $ENSHRINC" suffix="%" value={buyback} onChange={setBuyback} hint="0–50 (потолок в программе). Пишется ончейн; дев не платит больше доли, действовавшей при его запуске. Пока CA пустой, SOL копится в PDA выкупа." />
              <SaveBar dirty={buyback !== String(s.launch.buybackPct)} onSave={() => save("launch", { buybackPct: int(buyback) })} />
            </div>
          )}
          {f === "lend" && lend && (
            <p className="muted small top-gap" data-testid="lend-stats">
              Мандатов открыто: <b>{lend.open}</b> (всего {lend.total}) · в них сейчас <b>{(Number(lend.equityLamports) / 1e9).toFixed(3)} SOL</b> ·
              выплачено трейдерам {(Number(lend.paidLamports) / 1e9).toFixed(3)} SOL · трейдеров на витрине: {lend.traders}.
              Создавать мандаты могут тиры с отметкой «Lend your bag» во вкладке «Токен и тиры». Мандаты с истёкшим сроком закрываются сами, даже если функция выключена.
            </p>
          )}
        </Card>
      ))}
      <Card title="Проверить как админ">
        <p className="muted small">Откроет приложение в новой вкладке с правом видеть обновления в режиме «Только админ». Больше этот режим ничего не даёт. Закончится, когда вы выйдете из админки.</p>
        <button className="btn ghost" onClick={openPreview} disabled={!preview}>Открыть приложение в режиме админа</button>
      </Card>
    </div>
  );
}

// ---------------- users ----------------
function UsersTab({ s, setToast }: { s: Settings; setToast(t: string): void }) {
  const [q, setQ] = useState("");
  const [offset, setOffset] = useState(0);
  const [data, setData] = useState<any>(null);
  const [open, setOpen] = useState<number | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const load = useCallback((query: string, off: number) => api("GET", `users?q=${encodeURIComponent(query)}&offset=${off}`).then(setData).catch((e) => setErr(e.message)), []);
  useEffect(() => { load("", 0); }, [load]);
  return (
    <div className="page">
      <h1>Пользователи</h1>
      <form className="row" onSubmit={(e) => { e.preventDefault(); setOffset(0); load(q, 0); }}>
        <input className="grow" placeholder="Поиск: кошелёк Privy, адрес Enshrinc-кошелька, ID" value={q} onChange={(e) => setQ(e.target.value.trim())} aria-label="Поиск" />
        <button className="btn ghost">Найти</button>
      </form>
      {err && <p className="error">{err}</p>}
      {data && (
        <Card title={`Всего: ${n(data.total)}`}>
          <div className="scroll">
            <table>
              <thead><tr><th>ID</th><th>Кошелёк Privy</th><th>Тир</th><th>Кошельков</th><th>Сделок</th><th>Оборот</th><th>Последний вход</th></tr></thead>
              <tbody>
                {data.items.map((u: any) => (
                  <tr key={u.id} className="click" onClick={() => setOpen(u.id)} tabIndex={0} onKeyDown={(e) => e.key === "Enter" && setOpen(u.id)}>
                    <td>{u.id}</td><td className="mono">{short(u.wallet, 6)}</td><td>{u.tier ?? <span className="muted">по балансу</span>}{u.betaTier && <span className="tag">вручную</span>}</td>
                    <td>{u.vaults}</td><td>{u.trades}</td><td>{sol(u.turnoverLamports, 2)}</td><td>{when(u.lastSeen)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <div className="row between">
            <button className="btn ghost sm" disabled={offset === 0} onClick={() => { const o = Math.max(0, offset - 50); setOffset(o); load(q, o); }}>← Назад</button>
            <button className="btn ghost sm" disabled={data.items.length < 50} onClick={() => { const o = offset + 50; setOffset(o); load(q, o); }}>Дальше →</button>
          </div>
        </Card>
      )}
      {open !== null && <UserDetail id={open} s={s} onClose={() => setOpen(null)} onChanged={() => { setToast("Тир изменён"); load(q, offset); }} />}
    </div>
  );
}
function UserDetail({ id, s, onClose, onChanged }: { id: number; s: Settings; onClose(): void; onChanged(): void }) {
  const [d, setD] = useState<any>(null);
  const [err, setErr] = useState<string | null>(null);
  const load = useCallback(() => api("GET", `users/${id}`).then(setD).catch((e) => setErr(e.message)), [id]);
  useEffect(() => { load(); }, [load]);
  useEffect(() => { const k = (e: KeyboardEvent) => e.key === "Escape" && onClose(); window.addEventListener("keydown", k); return () => window.removeEventListener("keydown", k); }, [onClose]);
  const setTier = async (tier: string | null) => { try { await api("POST", `users/${id}/tier`, { tier }); await load(); onChanged(); } catch (e) { setErr((e as Error).message); } };
  return (
    <div className="overlay" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="drawer" role="dialog" aria-modal="true" aria-label={`Пользователь ${id}`}>
        <div className="card-head"><h2>Пользователь #{id}</h2><button className="btn ghost sm" onClick={onClose}>Закрыть</button></div>
        {err && <p className="error">{err}</p>}
        {!d ? <p className="muted">Загрузка…</p> : (
          <>
            <dl className="kv">
              <dt>Privy</dt><dd className="mono">{d.user.did}</dd>
              <dt>Кошелёк Privy</dt><dd className="mono">{d.user.wallet ?? "—"}</dd>
              <dt>Тир</dt><dd>{d.tier?.tier?.name ?? "—"} {d.tier?.holdings && <span className="muted">(${d.tier.holdings.usd.toFixed(2)} в $ENSHRINC)</span>}</dd>
              <dt>Оборот</dt><dd>{sol(d.turnoverLamports, 3)} · {d.trades} сделок · комиссий {sol(d.feesLamports, 4)}</dd>
              <dt>С нами с</dt><dd>{when(d.user.createdAt)} · последний вход {when(d.user.lastSeen)}</dd>
            </dl>
            {!s.token.ca && (
              <div className="row">
                <span>Тир вручную (бета):</span>
                <select value={d.user.betaTier ?? ""} onChange={(e) => setTier(e.target.value || null)} aria-label="Тир вручную">
                  <option value="">по умолчанию ({s.beta.defaultTier})</option>
                  {s.tiers.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
                </select>
              </div>
            )}
            <h3>Кошельки и ключи</h3>
            {d.vaults.length === 0 && <p className="muted">Кошелька ещё нет.</p>}
            {d.vaults.map((v: any) => (
              <div key={v.address} className="sub-card">
                <div className="mono"><a href={solscan("account", v.address)} target="_blank" rel="noreferrer noopener">{v.address}</a></div>
                <div className="muted small">создан {when(v.createdAt)} · ключей: {v.sessions.length}</div>
                {v.sessions.length > 0 && (
                  <table className="small">
                    <thead><tr><th>Ключ</th><th>Лимит/сделка</th><th>Лимит/сутки</th><th>Сделок</th><th>Объём</th><th>Истекает</th></tr></thead>
                    <tbody>{v.sessions.map((k: any) => <tr key={k.key}><td className="mono">{short(k.key)}</td><td>{sol(k.rules.perTradeLamports, 3)}</td><td>{sol(k.rules.dailyLamports, 3)}</td><td>{k.trades}</td><td>{sol(k.volumeLamports, 3)}</td><td>{k.expired ? "истёк" : when(k.rules.expiresAt * 1000)}</td></tr>)}</tbody>
                  </table>
                )}
              </div>
            ))}
            <h3>Последние операции</h3>
            <table className="small">
              <thead><tr><th>Когда</th><th>Что</th><th>SOL</th><th>Комиссия</th><th>Tx</th></tr></thead>
              <tbody>{d.events.map((e: any) => <tr key={e.id} className={e.ok ? "" : "bad-row"}><td>{when(e.time)}</td><td>{e.kind}{e.side ? ` ${e.side}` : ""}{e.error ? ` — ${e.error}` : ""}</td><td>{e.solAmount ? sol(e.solAmount, 4) : "—"}</td><td>{e.fee ? sol(e.fee, 5) : ""}</td><td><a className="mono" href={solscan("tx", e.sig)} target="_blank" rel="noreferrer noopener">{short(e.sig)}</a></td></tr>)}</tbody>
            </table>
          </>
        )}
      </div>
    </div>
  );
}

// ---------------- monitoring ----------------
function MonitorTab() {
  const [range, setRange] = useState<"24h" | "7d" | "30d">("24h");
  const [m, setM] = useState<any>(null);
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => { setM(null); api("GET", `monitor?range=${range}`).then(setM).catch((e) => setErr(e.message)); }, [range]);
  return (
    <div className="page">
      <div className="row between"><h1>Мониторинг</h1>
        <div className="seg" role="radiogroup" aria-label="Период">{(["24h", "7d", "30d"] as const).map((r) => <button key={r} role="radio" aria-checked={range === r} className={range === r ? "on" : ""} onClick={() => setRange(r)}>{r === "24h" ? "24 часа" : r === "7d" ? "7 дней" : "30 дней"}</button>)}</div>
      </div>
      {err && <p className="error">{err}</p>}
      {!m ? <p className="muted">Загрузка…</p> : (
        <>
          <div className="stats">
            <Stat label="Депозиты" value={n(m.deposits.count)} sub={`${sol(m.deposits.solLamports, 2)} в SOL`} />
            <Stat label="Выводы" value={n(m.withdrawals.count)} sub={`${sol(m.withdrawals.solLamports, 2)} в SOL`} />
            <Stat label="Сделки" value={n(m.trades.count)} sub={`оборот ${sol(m.trades.volumeLamports, 2)} · кошельков ${m.trades.activeVaults}`} />
            <Stat label="Доход казны" value={sol(m.treasury.feeLamports, 4)} sub="комиссии со сделок" tone="ok" />
            <Stat label="Отклонённые транзакции" value={n(m.rejected.total)} sub={`в сети ${m.rejected.onchain} · симуляция ${m.rejected.simulation} · релеер ${m.rejected.relayerFailed}`} tone={m.rejected.total ? "warn" : undefined} />
            <Stat label="Ошибки RPC" value={n(m.errors.rpc)} tone={m.errors.rpc ? "warn" : "ok"} />
            <Stat label="Ошибки свопов" value={n(m.errors.swap)} tone={m.errors.swap ? "warn" : "ok"} />
            <Stat label="Баланс релеера" value={sol(m.chain.relayer.balanceLamports, 3)} sub={`потрачено за период ${sol(m.relayer.spentLamports, 4)} · ${m.relayer.txs} tx`} tone={m.chain.relayer.balanceLamports !== null && m.chain.relayer.balanceLamports < m.chain.relayer.lowBalanceAlertLamports ? "bad" : undefined} />
            <Stat label="Пользователи" value={n(m.users.total)} sub={`новых ${m.users.new} · активных ${m.users.active}`} />
            <Stat label="Новые кошельки" value={n(m.vaultsCreated)} />
          </div>
          <Card title="По дням">
            <div className="scroll"><table>
              <thead><tr><th>День (UTC)</th><th>Депозиты</th><th>Выводы</th><th>Сделки</th><th>Оборот</th><th>Доход казны</th><th>Отклонено</th></tr></thead>
              <tbody>{m.daily.map((d: any) => <tr key={d.day}><td>{d.day}</td><td>{d.deposits}</td><td>{d.withdrawals}</td><td>{d.trades}</td><td>{sol(d.volume_lamports, 2)}</td><td>{sol(d.fee_lamports, 4)}</td><td>{d.rejected}</td></tr>)}</tbody>
            </table></div>
            {m.daily.length === 0 && <p className="muted">Пока нет операций.</p>}
          </Card>
          <Card title="Отклонённые транзакции">
            {m.rejected.recent.length === 0 ? <p className="muted">Нет.</p> : <table className="small"><thead><tr><th>Когда</th><th>Где</th><th>Причина</th><th>Tx</th></tr></thead>
              <tbody>{m.rejected.recent.map((r: any, i: number) => <tr key={i}><td>{when(r.at)}</td><td>{{ onchain: "в сети", relayer: "релеер", simulation: "симуляция" }[r.source as string] ?? r.source}</td><td className="wrap">{r.error}</td><td>{r.sig ? <a className="mono" href={solscan("tx", r.sig)} target="_blank" rel="noreferrer noopener">{short(r.sig)}</a> : "—"}</td></tr>)}</tbody></table>}
          </Card>
          <Card title="Ошибки">
            {m.errors.bySource.length === 0 ? <p className="muted">Нет ошибок за период.</p> : (
              <>
                <p className="small">{m.errors.bySource.map((e: any) => `${e.source}: ${e.n}`).join(" · ")}</p>
                <table className="small"><thead><tr><th>Когда</th><th>Источник</th><th>Сообщение</th></tr></thead>
                  <tbody>{m.errors.recent.map((e: any) => <tr key={e.id}><td>{when(e.created_at)}</td><td className="mono">{e.source}</td><td className="wrap">{e.message}</td></tr>)}</tbody></table>
              </>
            )}
          </Card>
        </>
      )}
    </div>
  );
}

// ---------------- alerts ----------------
function AlertsTab({ ov, save, setToast }: { ov: Overview; save: Save; setToast(t: string): void }) {
  const a = ov.settings.alerts;
  const [f, setF] = useState({ token: a.telegramBotToken, chat: a.telegramChatId, hook: a.webhookUrl, errs: String(a.errorsPer10Min), fails: String(a.txFailuresPer10Min) });
  const [hist, setHist] = useState<Alert[] | null>(null);
  const [test, setTest] = useState<string | null>(null);
  useEffect(() => { api("GET", "alerts").then((r) => setHist(r.items)).catch(() => setHist([])); }, []);
  return (
    <div className="page">
      <h1>Алерты</h1>
      <Card title="Куда слать">
        <p className="muted small">Проверка каждую минуту: баланс релеера ниже порога, RPC не отвечает, всплеск ошибок, падающие транзакции релеера, 80% суточного бюджета, блокировка входа в админку. Сообщение приходит при открытии алерта и при его решении.</p>
        <div className="grid2">
          <label className="field"><span>Telegram: токен бота</span><input type="password" autoComplete="off" value={f.token} placeholder={ov.telegramFromEnv ? "задан на сервере" : "123456:ABC…"} onChange={(e) => setF({ ...f, token: e.target.value.trim() })} /><small>Создать бота: @BotFather → /newbot. Токен не показывается после сохранения.</small></label>
          <label className="field"><span>Telegram: chat id</span><input value={f.chat} placeholder="например 123456789" onChange={(e) => setF({ ...f, chat: e.target.value.trim() })} /><small>Напишите боту /start, затем узнайте id у @userinfobot.</small></label>
          <label className="field"><span>Webhook (необязательно)</span><input value={f.hook} placeholder="https://…" onChange={(e) => setF({ ...f, hook: e.target.value.trim() })} /></label>
          <div className="grid2">
            <Num label="Ошибок за 10 мин" value={f.errs} onChange={(v) => setF({ ...f, errs: v })} />
            <Num label="Упавших tx за 10 мин" value={f.fails} onChange={(v) => setF({ ...f, fails: v })} />
          </div>
        </div>
        <div className="row between">
          <div className="row"><button className="btn ghost sm" onClick={async () => { const r = await api("POST", "alerts/test"); setTest(`Telegram: ${r.telegram === null ? "не настроен" : r.telegram ? "доставлено" : "ошибка"} · webhook: ${r.webhook === null ? "не настроен" : r.webhook ? "доставлено" : "ошибка"}`); }}>Отправить тест</button>{test && <span className="small">{test}</span>}</div>
          <SaveBar onSave={async () => { await save("alerts", { telegramBotToken: f.token, telegramChatId: f.chat, webhookUrl: f.hook, errorsPer10Min: int(f.errs), txFailuresPer10Min: int(f.fails) }); setToast("Настройки алертов сохранены"); }} />
        </div>
      </Card>
      <Card title="История">
        {!hist ? <p className="muted">Загрузка…</p> : hist.length === 0 ? <p className="muted">Алертов ещё не было.</p> : <ul className="alerts">{hist.map((x) => <AlertRow key={x.id} a={x} />)}</ul>}
      </Card>
    </div>
  );
}

// ---------------- audit ----------------
const ACTION_LABEL: Record<string, string> = {
  login: "Вход", login_failed: "Неверный пароль", login_blocked: "Попытка входа при блокировке", lockout: "Блокировка входа", logout: "Выход", pause: "Аварийный режим",
  "user.tier": "Тир пользователя", password: "Смена пароля", "alerts.test": "Тест алертов",
};
function AuditTab() {
  const [items, setItems] = useState<any[]>([]);
  const [next, setNext] = useState<number | null>(null);
  const [loaded, setLoaded] = useState(false);
  const more = useCallback((before: number | null) => api("GET", `audit${before ? `?before=${before}` : ""}`).then((r) => { setItems((x) => (before ? [...x, ...r.items] : r.items)); setNext(r.next); setLoaded(true); }), []);
  useEffect(() => { more(null); }, [more]);
  return (
    <div className="page">
      <h1>Журнал действий</h1>
      <Card>
        {!loaded ? <p className="muted">Загрузка…</p> : (
          <table className="small">
            <thead><tr><th>Когда</th><th>Действие</th><th>IP</th><th>Подробности</th></tr></thead>
            <tbody>{items.map((e) => (
              <tr key={e.id}><td>{when(e.created_at)}</td><td>{ACTION_LABEL[e.action] ?? (e.action.startsWith("settings.") ? `Настройки: ${e.action.slice(9)}` : e.action)}</td><td className="mono">{e.ip}</td>
                <td>{e.detail && <details><summary>показать</summary><pre>{JSON.stringify(e.detail, null, 2)}</pre></details>}</td></tr>
            ))}</tbody>
          </table>
        )}
        {next && <button className="btn ghost sm" onClick={() => more(next)}>Ещё</button>}
      </Card>
    </div>
  );
}

// ---------------- password ----------------
function SecurityTab({ onOut }: { onOut(): void }) {
  const [cur, setCur] = useState("");
  const [next, setNext] = useState("");
  const [again, setAgain] = useState("");
  return (
    <div className="page">
      <h1>Пароль</h1>
      <Card title="Сменить пароль">
        <p className="muted small">Хранится только хеш Argon2id. После смены все открытые сессии и режим админа в приложении закрываются.</p>
        <div className="grid3">
          <label className="field"><span>Текущий пароль</span><input type="password" autoComplete="current-password" value={cur} onChange={(e) => setCur(e.target.value)} /></label>
          <label className="field"><span>Новый (от 12 символов)</span><input type="password" autoComplete="new-password" value={next} onChange={(e) => setNext(e.target.value)} /></label>
          <label className="field"><span>Ещё раз</span><input type="password" autoComplete="new-password" value={again} onChange={(e) => setAgain(e.target.value)} /></label>
        </div>
        <SaveBar label="Сменить" dirty={!!cur && next.length >= 12 && next === again} onSave={async () => { await api("POST", "password", { current: cur, next }); localStorage.removeItem(PREVIEW_KEY); onOut(); }} />
      </Card>
    </div>
  );
}

export { AdminError };
