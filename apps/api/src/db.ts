// Postgres: schema migrations (append-only list) and the pool.
import pg from "pg";

export type Db = pg.Pool;

const MIGRATIONS: string[] = [
  // 1: core
  `CREATE TABLE users (
     id BIGSERIAL PRIMARY KEY,
     privy_did TEXT UNIQUE NOT NULL,
     wallet TEXT,                       -- Privy Solana wallet = vault guardian, holds $ENSHRINC for tiers
     beta_tier TEXT,                    -- admin override while no CA is set
     created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
     last_seen TIMESTAMPTZ NOT NULL DEFAULT now()
   );
   CREATE TABLE vaults (
     address TEXT PRIMARY KEY,
     user_id BIGINT NOT NULL REFERENCES users(id),
     pubkey TEXT NOT NULL,              -- SHRINCS public key, hex (48 B)
     guardian TEXT NOT NULL,
     shape SMALLINT NOT NULL,
     depth SMALLINT NOT NULL,
     created_sig TEXT,
     created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
     index_cursor TEXT,                 -- newest signature already indexed for the vault address
     indexed_at TIMESTAMPTZ
   );
   CREATE INDEX vaults_user ON vaults(user_id);
   CREATE TABLE token_accounts (       -- vault-owned token accounts the indexer follows
     address TEXT PRIMARY KEY,
     vault TEXT NOT NULL REFERENCES vaults(address),
     mint TEXT NOT NULL,
     index_cursor TEXT
   );
   CREATE TABLE events (
     id BIGSERIAL PRIMARY KEY,
     vault TEXT NOT NULL,
     sig TEXT NOT NULL,
     ix SMALLINT NOT NULL DEFAULT 0,    -- position inside the tx (several events per tx)
     kind TEXT NOT NULL,                -- deposit | withdraw | swap | session_create | session_update | session_revoke | vault_create | rejected
     ok BOOLEAN NOT NULL DEFAULT true,
     mint TEXT,                         -- null = SOL
     amount NUMERIC,                    -- raw units of mint (deposit/withdraw), token side of swaps
     sol_amount NUMERIC,                -- lamports (swap SOL side, SOL deposit/withdraw)
     side TEXT,                         -- buy | sell
     fee NUMERIC,                       -- platform fee, lamports
     session_key TEXT,
     counterparty TEXT,                 -- deposit source / withdraw destination
     error TEXT,
     slot BIGINT,
     block_time TIMESTAMPTZ,
     created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
     UNIQUE (sig, vault, ix, kind)
   );
   CREATE INDEX events_vault_time ON events(vault, id DESC);
   CREATE INDEX events_kind_time ON events(kind, created_at DESC);
   CREATE TABLE relayer_txs (          -- every tx the relayer paid for
     sig TEXT PRIMARY KEY,
     kind TEXT NOT NULL,
     vault TEXT,
     user_id BIGINT,
     net_lamports BIGINT NOT NULL DEFAULT 0, -- relayer balance outflow (negative = rent refunded)
     ok BOOLEAN,
     error TEXT,
     created_at TIMESTAMPTZ NOT NULL DEFAULT now()
   );
   CREATE INDEX relayer_txs_time ON relayer_txs(created_at DESC);
   CREATE TABLE settings (
     key TEXT PRIMARY KEY,
     value JSONB NOT NULL,
     updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
     updated_by TEXT
   );
   CREATE TABLE app_errors (           -- RPC / swap / indexer failures for monitoring
     id BIGSERIAL PRIMARY KEY,
     source TEXT NOT NULL,
     message TEXT NOT NULL,
     created_at TIMESTAMPTZ NOT NULL DEFAULT now()
   );`,
  // 2: admin panel: audit log, alerts, password (overrides ADMIN_PASSWORD_HASH once changed in the panel)
  `CREATE TABLE admin_audit (
     id BIGSERIAL PRIMARY KEY,
     action TEXT NOT NULL,              -- login | login_failed | lockout | logout | settings.<key> | pause | user.tier | password | alerts.test
     detail JSONB,
     ip TEXT,
     created_at TIMESTAMPTZ NOT NULL DEFAULT now()
   );
   CREATE INDEX admin_audit_time ON admin_audit(id DESC);
   CREATE TABLE alerts (
     id BIGSERIAL PRIMARY KEY,
     key TEXT NOT NULL,                 -- relayer_low | rpc_down | errors | tx_failures | budget | lockout | ...
     level TEXT NOT NULL,               -- warn | critical
     message TEXT NOT NULL,
     opened_at TIMESTAMPTZ NOT NULL DEFAULT now(),
     resolved_at TIMESTAMPTZ,
     notified BOOLEAN NOT NULL DEFAULT false
   );
   CREATE UNIQUE INDEX alerts_open ON alerts(key) WHERE resolved_at IS NULL;
   CREATE TABLE admin_secret (
     id SMALLINT PRIMARY KEY DEFAULT 1 CHECK (id = 1),
     password_hash TEXT NOT NULL,
     updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
   );
   CREATE INDEX app_errors_time ON app_errors(created_at DESC);
   CREATE INDEX relayer_txs_ok ON relayer_txs(created_at DESC) WHERE NOT ok;`,
  // Enshrinc Launch: self-hosted coin metadata + images, launches made through the app, buybacks
  `CREATE TABLE launch_assets (id TEXT PRIMARY KEY, mime TEXT NOT NULL, body BYTEA NOT NULL, user_id BIGINT, created_at TIMESTAMPTZ NOT NULL DEFAULT now());
   CREATE TABLE launches (
     mint TEXT PRIMARY KEY, vault TEXT NOT NULL, user_id BIGINT, name TEXT, symbol TEXT, uri TEXT, image TEXT, signature TEXT,
     created_at TIMESTAMPTZ NOT NULL DEFAULT now());
   CREATE INDEX launches_vault ON launches(vault, created_at DESC);
   CREATE TABLE launch_buybacks (signature TEXT PRIMARY KEY, lamports NUMERIC NOT NULL, tokens NUMERIC NOT NULL, created_at TIMESTAMPTZ NOT NULL DEFAULT now());`,
  // Lend your bag: trader profiles, owner->trader requests, mandates (on-chain accounts we follow), equity snapshots
  `CREATE TABLE trader_profiles (
     user_id BIGINT PRIMARY KEY REFERENCES users(id), handle TEXT UNIQUE NOT NULL, bio TEXT NOT NULL DEFAULT '', payout TEXT NOT NULL,
     public BOOLEAN NOT NULL DEFAULT false, accepting BOOLEAN NOT NULL DEFAULT false,
     created_at TIMESTAMPTZ NOT NULL DEFAULT now(), updated_at TIMESTAMPTZ NOT NULL DEFAULT now());
   CREATE TABLE lend_requests (
     id UUID PRIMARY KEY, owner_user_id BIGINT NOT NULL REFERENCES users(id), vault TEXT NOT NULL, trader_user_id BIGINT NOT NULL REFERENCES users(id),
     amount NUMERIC NOT NULL, share_bps INT NOT NULL, rules JSONB NOT NULL, note TEXT NOT NULL DEFAULT '',
     status TEXT NOT NULL,              -- pending | accepted | declined | cancelled | funded
     trader_key TEXT, mandate TEXT,
     created_at TIMESTAMPTZ NOT NULL DEFAULT now(), updated_at TIMESTAMPTZ NOT NULL DEFAULT now());
   CREATE INDEX lend_requests_owner ON lend_requests(owner_user_id, created_at DESC);
   CREATE INDEX lend_requests_trader ON lend_requests(trader_user_id, created_at DESC);
   CREATE TABLE mandates (
     address TEXT PRIMARY KEY, vault TEXT NOT NULL, owner_user_id BIGINT NOT NULL REFERENCES users(id), trader_user_id BIGINT REFERENCES users(id),
     trader_key TEXT NOT NULL, payout TEXT NOT NULL, share_bps INT NOT NULL, deposit NUMERIC NOT NULL, rules JSONB NOT NULL, request_id UUID,
     created_sig TEXT, created_at TIMESTAMPTZ NOT NULL DEFAULT now(), closed_at TIMESTAMPTZ,
     last_equity NUMERIC NOT NULL DEFAULT 0,  -- liquidation-value equity at the last snapshot (final at close)
     last_paid NUMERIC NOT NULL DEFAULT 0, volume NUMERIC NOT NULL DEFAULT 0, trades INT NOT NULL DEFAULT 0, max_dd_bps INT NOT NULL DEFAULT 0,
     index_cursor TEXT);
   CREATE INDEX mandates_owner ON mandates(owner_user_id);
   CREATE INDEX mandates_trader ON mandates(trader_user_id);
   CREATE TABLE mandate_snapshots (mandate TEXT NOT NULL, at TIMESTAMPTZ NOT NULL DEFAULT now(), equity NUMERIC NOT NULL, paid NUMERIC NOT NULL, PRIMARY KEY (mandate, at));`,
  // 5: Stealth: sub-wallets (PDA ["stealth", vault, idx]) we created and follow; vaults with Stealth on
  `CREATE TABLE stealth_subs (address TEXT PRIMARY KEY, vault TEXT NOT NULL REFERENCES vaults(address), idx SMALLINT NOT NULL,
     last_trade_at TIMESTAMPTZ, index_cursor TEXT, UNIQUE (vault, idx));
   ALTER TABLE vaults ADD COLUMN stealth BOOLEAN NOT NULL DEFAULT false, ADD COLUMN stealth_next_at TIMESTAMPTZ;`,
  // 6: Limit / TP / SL orders: session keys the owner trusted to the server (sealed), and the orders
  `CREATE TABLE order_keys (
     pubkey TEXT PRIMARY KEY, vault TEXT NOT NULL REFERENCES vaults(address), user_id BIGINT NOT NULL REFERENCES users(id),
     iv TEXT NOT NULL, ct TEXT NOT NULL, created_at TIMESTAMPTZ NOT NULL DEFAULT now());
   CREATE INDEX order_keys_vault ON order_keys(vault);
   CREATE TABLE orders (
     id UUID PRIMARY KEY, user_id BIGINT NOT NULL REFERENCES users(id), vault TEXT NOT NULL REFERENCES vaults(address),
     session_key TEXT NOT NULL, mint TEXT NOT NULL,
     kind TEXT NOT NULL,                -- limit_buy | take_profit | stop_loss | trailing_stop
     amount NUMERIC,                    -- buy: lamports in; sell: raw token units (null = sell_bps of the holding)
     sell_bps INT,
     trigger_price DOUBLE PRECISION,    -- USD per token (null for trailing_stop)
     trail_bps INT, peak_price DOUBLE PRECISION, ref_price DOUBLE PRECISION,
     slippage_bps INT NOT NULL, group_id UUID,          -- one-cancels-other (TP + SL placed together)
     status TEXT NOT NULL DEFAULT 'active', -- active | executing | filled | cancelled | failed | expired
     attempts INT NOT NULL DEFAULT 0, next_try_at TIMESTAMPTZ, error TEXT, signature TEXT,
     fill_price DOUBLE PRECISION, in_amount NUMERIC, out_amount NUMERIC,
     expires_at TIMESTAMPTZ NOT NULL, created_at TIMESTAMPTZ NOT NULL DEFAULT now(), updated_at TIMESTAMPTZ NOT NULL DEFAULT now());
   CREATE INDEX orders_active ON orders(mint) WHERE status = 'active';
   CREATE INDEX orders_vault ON orders(vault, created_at DESC);`,
  // 7: Telegram bot: a private chat linked to one vault and one trusted session key (order_keys)
  `CREATE TABLE tg_links (
     chat_id BIGINT PRIMARY KEY, user_id BIGINT NOT NULL REFERENCES users(id), vault TEXT NOT NULL REFERENCES vaults(address),
     session_key TEXT NOT NULL, username TEXT, created_at TIMESTAMPTZ NOT NULL DEFAULT now());
   CREATE INDEX tg_links_vault ON tg_links(vault);`,
];

export async function connectDb(url: string): Promise<Db> {
  const pool = new pg.Pool({ connectionString: url, max: 10 });
  await migrate(pool);
  return pool;
}

export async function migrate(pool: Db) {
  const c = await pool.connect();
  try {
    await c.query("SELECT pg_advisory_lock(727001)");
    await c.query("CREATE TABLE IF NOT EXISTS schema_migrations (version INT PRIMARY KEY, applied_at TIMESTAMPTZ NOT NULL DEFAULT now())");
    const { rows } = await c.query("SELECT COALESCE(MAX(version), 0) AS v FROM schema_migrations");
    for (let v = Number(rows[0].v) + 1; v <= MIGRATIONS.length; v++) {
      await c.query("BEGIN");
      await c.query(MIGRATIONS[v - 1]);
      await c.query("INSERT INTO schema_migrations(version) VALUES ($1)", [v]);
      await c.query("COMMIT");
    }
  } catch (err) {
    await c.query("ROLLBACK").catch(() => {});
    throw err;
  } finally {
    await c.query("SELECT pg_advisory_unlock(727001)").catch(() => {});
    c.release();
  }
}

export async function logError(db: Db, source: string, err: unknown) {
  const message = String((err as any)?.message ?? err).slice(0, 2000);
  await db.query("INSERT INTO app_errors(source, message) VALUES ($1, $2)", [source, message]).catch(() => {});
}
