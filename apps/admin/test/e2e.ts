// Admin panel browser e2e on localnet (desktop + phone): login (wrong + right), emergency pause
// on and off (checked on chain), tiers, hidden update modes incl. the admin preview in the app,
// users (manual beta tier), monitoring, alerts, journal, logout. No horizontal overflow on phone.
// node apps/admin/test/e2e.ts http://127.0.0.1:5174   (after scripts/web-localnet.sh started the stack)
import { readFileSync, mkdirSync } from "node:fs";
import { homedir } from "node:os";
import { randomBytes } from "node:crypto";
import { chromium, type Page } from "playwright-core";
import { Connection, Keypair, PublicKey, SystemProgram, Transaction, LAMPORTS_PER_SOL, sendAndConfirmTransaction } from "@solana/web3.js";
import { Enshrinc, decodeConfig } from "../../../packages/enshrinc-sdk/src/index.ts";

const APP = process.argv[2] ?? "http://127.0.0.1:5174";
const T = JSON.parse(readFileSync("/tmp/enshrinc-web-localnet.json", "utf8"));
const API = "http://127.0.0.1:8787";
const conn = new Connection(T.rpc, "confirmed");
const deployer = Keypair.fromSecretKey(Uint8Array.from(JSON.parse(readFileSync(T.deployer, "utf8"))));
const P = new Enshrinc(new PublicKey(T.programId));
const SHOTS = "/tmp/enshrinc-shots";
mkdirSync(SHOTS, { recursive: true });
const exe = process.env.CHROME ?? `${homedir()}/.cache/ms-playwright/chromium-1254/chrome-linux64/chrome`;
const libs = process.env.CHROME_LIBS ?? `${homedir()}/.local/chromelibs/usr/lib/x86_64-linux-gnu`;

let failures = 0;
const ok = (label: string, cond: boolean, extra = "") => { console.log(`${cond ? "ok  " : "FAIL"} ${label}${extra ? `: ${extra}` : ""}`); if (!cond) failures++; };
async function step(label: string, f: () => Promise<unknown>) {
  try { const r = await f(); ok(label, r !== false); } catch (e) { ok(label, false, String((e as Error).message).split("\n")[0]); }
}
const onchainPaused = async () => decodeConfig((await conn.getAccountInfo(P.configPda(), "confirmed"))!.data).paused;
const cfg = async (h: Record<string, string> = {}) => (await fetch(`${API}/v1/config`, { headers: h })).json() as Promise<any>;

// a user with a wallet and a deposit, so Users and Monitoring have something to show
const wallet = Keypair.generate().publicKey.toBase58();
const DEV = { authorization: `Dev admin-e2e-${Date.now()}:${wallet}`, "content-type": "application/json" };
const created = await (await fetch(`${API}/v1/vaults`, { method: "POST", headers: DEV, body: JSON.stringify({ pubkey: randomBytes(48).toString("hex") }) })).json() as any;
ok("setup: user wallet created", typeof created.address === "string", JSON.stringify(created));
await sendAndConfirmTransaction(conn, new Transaction().add(SystemProgram.transfer({ fromPubkey: deployer.publicKey, toPubkey: new PublicKey(created.address), lamports: LAMPORTS_PER_SOL / 2 })), [deployer]);
await fetch(`${API}/v1/vaults/${created.address}/balances`, { headers: DEV }); // pokes the indexer

const browser = await chromium.launch({ executablePath: exe, headless: true, env: { ...process.env, LD_LIBRARY_PATH: [libs, process.env.LD_LIBRARY_PATH].filter(Boolean).join(":") } });
const nav = (page: Page, tab: string) => page.click(`nav a[href="#${tab}"]`);

for (const vp of [{ name: "desktop", viewport: { width: 1280, height: 860 }, isMobile: false }, { name: "phone", viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true }]) {
  console.log(`\n=== ${vp.name} ===`);
  const ctx = await browser.newContext({ viewport: vp.viewport, isMobile: vp.isMobile, hasTouch: (vp as any).hasTouch ?? false });
  const page = await ctx.newPage();
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(String(e)));
  page.on("dialog", (d) => d.accept());
  // fullPage under mobile emulation resizes the layout viewport for later steps: phone shots are viewport-only
  const shot = (n: string) => page.screenshot({ path: `${SHOTS}/admin-${vp.name}-${n}.png`, fullPage: !vp.isMobile });
  // the layout viewport must stay at the device width (a phone zooms out when content is wider)
  const noOverflow = async () => page.evaluate((w) => window.innerWidth === w && document.documentElement.scrollWidth <= w + 1, vp.viewport.width);

  await page.goto(T.admin);
  await step("login form shown, noindex", async () => { await page.waitForSelector("input[type=password]"); return (await page.locator('meta[name="robots"]').getAttribute("content"))?.includes("noindex"); });
  await step("wrong password -> clear error", async () => {
    await page.fill("input[type=password]", "not the password");
    await page.click("button:has-text('Войти')");
    await page.waitForSelector("[role=alert]");
    return (await page.textContent("[role=alert]"))?.includes("Wrong password");
  });
  await step("right password -> overview", async () => {
    await page.fill("input[type=password]", T.adminPassword);
    await page.click("button:has-text('Войти')");
    await page.waitForSelector("h1:has-text('Обзор')");
    await page.waitForSelector(".stat:has-text('Solana RPC') .value:has-text('работает')");
    return true;
  });
  await shot("overview");
  ok("phone: no horizontal overflow (overview)", !vp.isMobile || (await noOverflow()));

  if (vp.name === "desktop") {
    await step("emergency pause: one button, paused on chain, banner shown", async () => {
      await page.click("button:has-text('Аварийная пауза')");
      await page.waitForSelector(".banner.bad");
      await page.waitForSelector(".note:has-text('транзакция')", { timeout: 60_000 });
      return (await onchainPaused()) && (await cfg()).pause.trading === true;
    });
    await shot("paused");
    await step("resume: unpaused on chain", async () => {
      await page.click("button:has-text('Снять аварийную паузу')");
      await page.waitForSelector(".note:has-text('Пауза снята')", { timeout: 60_000 });
      await page.waitForSelector("button:has-text('Аварийная пауза')");
      return !(await onchainPaused()) && (await cfg()).pause.trading === false;
    });

    await nav(page, "token");
    await step("tiers: edit Holder threshold to $300 and save", async () => {
      await page.fill('table.edit tbody tr:nth-child(2) input[aria-label="Порог"]', "300");
      await page.click("section:has(h2:has-text('Тиры')) button:has-text('Сохранить')");
      await page.waitForSelector(".toast:has-text('Тиры сохранены')");
      return (await cfg()).tiers[1].minUsd === 300;
    });
    await step("tiers: fee above 1% refused with a message", async () => {
      await page.fill('table.edit tbody tr:nth-child(2) input[aria-label="Комиссия"]', "1.5");
      await page.click("section:has(h2:has-text('Тиры')) button:has-text('Сохранить')");
      await page.waitForSelector("section:has(h2:has-text('Тиры')) .error");
      return (await page.textContent("section:has(h2:has-text('Тиры')) .error"))?.includes("feeBps");
    });
    await shot("tiers");

    await nav(page, "features");
    await step("hidden update Lend -> admin only: public config hides it, preview shows it", async () => {
      await page.click("section:has(h2:has-text('Lend your bag')) button:has-text('Только админ')");
      await page.waitForSelector(".toast:has-text('Lend your bag')");
      const preview = (await page.evaluate(() => fetch("api/session").then((r) => r.json()))).preview;
      const [pub, pre] = [await cfg(), await cfg({ "x-enshrinc-preview": preview })];
      // the app (different origin locally) with the preview token: banner shown
      // the app (different origin locally) with the preview token sends it and gets the admin view
      const appPage = await ctx.newPage();
      await appPage.goto(APP);
      await appPage.evaluate((t) => localStorage.setItem("enshrinc.adminPreview", t), preview);
      const resp = appPage.waitForResponse((r) => r.url().endsWith("/v1/config") && r.request().method() === "GET");
      await appPage.reload();
      const seen = await (await resp).json();
      const sentHeader = (await resp).request().headers()["x-enshrinc-preview"] === preview;
      await appPage.close();
      return !("lend" in pub.features) && pre.features.lend === true && sentHeader && seen.preview === true && seen.features.lend === true;
    });
    await shot("features");
    await step("hidden update Lend -> on for all (confirm) -> visible publicly, then off", async () => {
      await page.click("section:has(h2:has-text('Lend your bag')) button:has-text('Для всех')");
      await page.waitForFunction(async () => (await fetch("http://127.0.0.1:8787/v1/config").then((r) => r.json())).features.lend === true);
      await page.click("section:has(h2:has-text('Lend your bag')) button:has-text('Выключено')");
      await page.waitForFunction(async () => !("lend" in (await fetch("http://127.0.0.1:8787/v1/config").then((r) => r.json())).features));
      return true;
    });

    await nav(page, "users");
    await step("users: search by wallet, open, set beta tier Pro", async () => {
      await page.fill("input[aria-label='Поиск']", created.address);
      await page.click("button:has-text('Найти')");
      await page.click("tbody tr.click >> nth=0");
      await page.waitForSelector(`.drawer a:has-text('${created.address}')`);
      await page.selectOption("select[aria-label='Тир вручную']", "pro");
      await page.waitForSelector(".toast:has-text('Тир изменён')");
      const me = await (await fetch(`${API}/v1/me`, { headers: DEV })).json() as any;
      return me.tier.tier.id === "pro";
    });
    await shot("user");
    await page.keyboard.press("Escape");

    await nav(page, "monitor");
    await step("monitoring: deposit counted, relayer balance, treasury income tile", async () => {
      await page.waitForSelector(".stat:has-text('Доход казны')");
      for (let i = 0; i < 10; i++) {
        const v = await page.textContent(".stat:has-text('Депозиты') .value");
        if (Number(v) >= 1) return true;
        await page.waitForTimeout(2000);
        await nav(page, "overview"); await nav(page, "monitor");
        await page.waitForSelector(".stat:has-text('Депозиты')");
      }
      return false;
    });
    await shot("monitor");

    await nav(page, "alerts");
    await step("alerts: test send reports 'not configured'", async () => {
      await page.click("button:has-text('Отправить тест')");
      await page.waitForSelector("text=Telegram: не настроен");
      return true;
    });
    await step("alerts: bad Telegram token refused", async () => {
      await page.fill("input[placeholder^='123456']", "nope");
      await page.click("section:has(h2:has-text('Куда слать')) button:has-text('Сохранить')");
      await page.waitForSelector("section:has(h2:has-text('Куда слать')) .error");
      return true;
    });

    await nav(page, "audit");
    await step("journal: pause, tiers, features, user tier, failed login recorded", async () => {
      await page.waitForSelector("td:has-text('Аварийный режим')");
      const t = await page.textContent("table");
      return ["Настройки: tiers", "Настройки: features", "Тир пользователя", "Неверный пароль", "Вход"].every((x) => t?.includes(x));
    });
    await shot("audit");
  } else {
    for (const tab of ["token", "relayer", "features", "users", "monitor", "alerts", "audit", "security"]) {
      await nav(page, tab);
      await page.waitForTimeout(400);
      ok(`phone: ${tab} fits the screen`, await noOverflow());
    }
    await nav(page, "monitor");
    await page.waitForSelector(".stat:has-text('Депозиты')");
    await shot("monitor");
  }

  await step("logout -> login form; API refuses the old session", async () => {
    await page.click("button:has-text('Выйти')");
    await page.waitForSelector("input[type=password]");
    const r = await page.evaluate(() => fetch("api/overview").then((x) => x.status));
    return r === 401;
  });
  ok("no page errors", errors.length === 0, errors.join(" | "));
  await ctx.close();
}

await browser.close();
console.log(failures === 0 ? "ADMIN E2E: ALL OK" : `ADMIN E2E: ${failures} FAILURES`);
process.exit(failures ? 1 : 0);
