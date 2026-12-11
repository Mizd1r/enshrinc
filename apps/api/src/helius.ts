// Helius enhanced webhook (mainnet) for every vault address and its token accounts, pointing at
// POST /v1/hooks/helius. On start the webhook is found by URL (created if missing) and its address
// list is brought up to date from the database; new vaults / token accounts are added as they
// appear (batched). Polling in the indexer stays as the fallback.
import type { Db } from "./db.ts";
import { logError } from "./db.ts";

export interface WebhookOpts {
  apiKey: string;
  url: string; // our endpoint
  secret: string; // sent by Helius as the Authorization header
  base?: string;
  fetchImpl?: typeof fetch;
  flushDelayMs?: number;
}

const MAX_ADDRESSES = 100_000; // Helius per-webhook cap

export class HeliusWebhook {
  private o: Required<WebhookOpts>;
  private db: Db;
  id: string | null = null;
  private known = new Set<string>();
  private pending = new Set<string>();
  private timer: NodeJS.Timeout | null = null;
  private busy: Promise<void> = Promise.resolve();

  constructor(db: Db, o: WebhookOpts) {
    this.db = db;
    this.o = { base: "https://api-mainnet.helius-rpc.com", fetchImpl: fetch, flushDelayMs: 3000, ...o };
  }

  get enabled() { return !!(this.o.apiKey && this.o.secret && this.o.url); }

  private async call(method: string, path: string, body?: unknown): Promise<any> {
    const r = await this.o.fetchImpl(`${this.o.base}/v0/webhooks${path}?api-key=${encodeURIComponent(this.o.apiKey)}`, {
      method, headers: body ? { "content-type": "application/json" } : {}, body: body ? JSON.stringify(body) : undefined, signal: AbortSignal.timeout(15_000),
    });
    const text = await r.text();
    // never echo the URL (it carries the API key)
    if (!r.ok) throw new Error(`Helius webhooks ${method} ${path || "/"}: HTTP ${r.status} ${text.slice(0, 200)}`);
    return text ? JSON.parse(text) : null;
  }

  private spec(addresses: string[]) {
    return { webhookURL: this.o.url, transactionTypes: ["ANY"], accountAddresses: addresses, webhookType: "enhanced", authHeader: this.o.secret };
  }

  private async dbAddresses(): Promise<string[]> {
    const { rows } = await this.db.query("SELECT address FROM vaults UNION SELECT address FROM token_accounts UNION SELECT address FROM stealth_subs");
    return rows.map((r: { address: string }) => r.address);
  }

  /** Find or create the webhook and make sure it covers every known address. */
  async sync(): Promise<{ id: string; addresses: number; changed: boolean }> {
    const run = this.busy.then(async () => {
      const all = await this.dbAddresses();
      const list: any[] = (await this.call("GET", "")) ?? [];
      const hook = list.find((w) => w?.webhookURL === this.o.url);
      const want = new Set([...all, ...this.pending]);
      let changed = false;
      if (!hook) {
        if (!want.size) return { id: "", addresses: 0, changed }; // Helius refuses an empty list; created with the first vault
        const created = await this.call("POST", "", this.spec([...want].slice(0, MAX_ADDRESSES)));
        this.id = created.webhookID;
        changed = true;
      } else {
        this.id = hook.webhookID;
        const have = new Set<string>(hook.accountAddresses ?? []);
        const settingsOk = hook.webhookType === "enhanced" && hook.authHeader === this.o.secret && (hook.transactionTypes ?? []).includes("ANY");
        const merged = new Set([...have, ...want]);
        if (merged.size !== have.size || !settingsOk) {
          await this.call("PUT", `/${this.id}`, this.spec([...merged].slice(0, MAX_ADDRESSES)));
          changed = true;
        }
        for (const a of have) this.known.add(a);
      }
      for (const a of want) this.known.add(a);
      this.pending.clear();
      return { id: this.id ?? "", addresses: this.known.size, changed };
    });
    this.busy = run.then(() => {}, () => {});
    return run;
  }

  /** Queue addresses (new vault, new token account); pushed to Helius in one batch shortly after. */
  watch(addresses: string[]) {
    if (!this.enabled) return;
    let added = false;
    for (const a of addresses) if (!this.known.has(a) && !this.pending.has(a)) { this.pending.add(a); added = true; }
    if (added && !this.timer) this.timer = setTimeout(() => { this.timer = null; this.flush().catch((e) => this.retry(e)); }, this.o.flushDelayMs);
  }

  private retry(e: unknown) {
    void logError(this.db, "helius_webhook", e);
    if (!this.timer) this.timer = setTimeout(() => { this.timer = null; this.flush().catch((e2) => this.retry(e2)); }, 60_000);
  }

  async flush() {
    if (!this.pending.size) return;
    if (!this.id) { await this.sync(); return; }
    const run = this.busy.then(async () => {
      const batch = [...this.pending];
      // re-read so a change made elsewhere (dashboard) is not overwritten
      const hook = await this.call("GET", `/${this.id}`);
      const merged = new Set<string>([...(hook?.accountAddresses ?? []), ...this.known, ...batch]);
      await this.call("PUT", `/${this.id}`, this.spec([...merged].slice(0, MAX_ADDRESSES)));
      for (const a of merged) this.known.add(a);
      for (const a of batch) this.pending.delete(a);
    });
    this.busy = run.then(() => {}, () => {});
    return run;
  }

  stop() { if (this.timer) clearTimeout(this.timer); }
}
