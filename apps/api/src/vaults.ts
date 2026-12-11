// Vaults: create (relayer pays rent), link on recovery, balances, session keys, history, PnL.
import { PublicKey } from "@solana/web3.js";
import bs58 from "bs58";
import type { Ctx } from "./ctx.ts";
import type { User } from "./auth.ts";
import type { TokenInfo } from "./market.ts";
import { bad, forbidden, notFound, limited, paused } from "./errors.ts";
import {
  Enshrinc, decodeVault, decodeSession, dailyLeft, rulesToJson, DISC, SESSION, VAULT, SHAPE_BALANCED, DEFAULT_DEPTH,
  TOKEN_PROGRAM, TOKEN_2022_PROGRAM, WSOL_MINT,
} from "../../../packages/enshrinc-sdk/src/index.ts";

const day = () => Math.floor(Date.now() / 86_400_000);
const hex = (b: Uint8Array) => Buffer.from(b).toString("hex");

export async function ownedVault(c: Ctx, u: User, address: string) {
  const { rows } = await c.db.query("SELECT * FROM vaults WHERE address = $1", [address]);
  if (!rows[0]) throw notFound("Unknown vault");
  if (Number(rows[0].user_id) !== u.id) throw forbidden("Not your vault");
  return rows[0];
}

export async function vaultState(c: Ctx, address: string) {
  const info = await c.chain.conn.getAccountInfo(new PublicKey(address), "confirmed");
  if (!info || !info.owner.equals(c.chain.program.programId)) throw notFound("Vault account not found on chain");
  return { state: decodeVault(info.data), lamports: info.lamports };
}

export async function listVaults(c: Ctx, u: User) {
  const { rows } = await c.db.query("SELECT address, pubkey, guardian, shape, depth, created_sig, created_at FROM vaults WHERE user_id = $1 ORDER BY created_at", [u.id]);
  return rows.map((r) => ({ address: r.address, pubkey: r.pubkey, guardian: r.guardian, shape: r.shape, depth: r.depth, createdSig: r.created_sig, createdAt: new Date(r.created_at).toISOString() }));
}

/**
 * Create the vault for a SHRINCS public key with the user's Privy wallet as guardian, or link
 * an existing one (recovery on a new device: same 24 words + same Privy login -> same PDA).
 */
export async function createOrLinkVault(c: Ctx, u: User, body: { pubkey: string; guardian?: string; depth?: number }) {
  if (!/^[0-9a-f]{96}$/i.test(body.pubkey)) throw bad("pubkey must be 48 bytes hex");
  const guardian = body.guardian ?? u.wallet;
  if (!guardian || !u.wallets.includes(guardian)) throw bad("guardian must be one of your Privy Solana wallets");
  const depth = body.depth ?? DEFAULT_DEPTH;
  if (!Number.isInteger(depth) || depth < 1 || depth > 20) throw bad("bad depth");
  const pk = Uint8Array.from(Buffer.from(body.pubkey, "hex"));
  const g = new PublicKey(guardian);
  const P = c.chain.program;
  const vault = P.vaultPda(pk, g, SHAPE_BALANCED, depth);
  const addr = vault.toBase58();

  const existing = await c.db.query("SELECT user_id FROM vaults WHERE address = $1", [addr]);
  if (existing.rows[0] && Number(existing.rows[0].user_id) !== u.id) throw forbidden("This vault belongs to another account");
  const info = await c.chain.conn.getAccountInfo(vault, "confirmed");
  let sig: string | null = null;
  let created = false;
  if (!info) {
    const s = await c.settings.get();
    if (s.pause.deposits) throw paused("New wallets are paused for maintenance. Existing wallets and withdrawals work.");
    const n = await c.kv.incrBy(`vc:${u.id}:${day()}`, 1, 86400);
    if (n > s.relayer.vaultCreatesPerUserPerDay) throw limited("Too many new wallets today");
    const rent = await c.chain.conn.getMinimumBalanceForRentExemption(VAULT.LEN);
    sig = await c.relay.sendOwn([P.createVault(c.chain.relayer.publicKey, pk, g, SHAPE_BALANCED, depth)], {
      cu: 60_000, priority: s.relayer.priorityMicroLamports, kind: "create_vault", vault: addr, userId: u.id, budget: s.relayer.dailyBudgetLamports, extraLamports: rent,
    });
    created = true;
  } else if (!info.owner.equals(P.programId)) throw bad("Address is not an Enshrinc vault");
  await c.db.query(
    `INSERT INTO vaults(address, user_id, pubkey, guardian, shape, depth, created_sig) VALUES ($1,$2,$3,$4,$5,$6,$7)
     ON CONFLICT (address) DO NOTHING`,
    [addr, u.id, body.pubkey.toLowerCase(), guardian, SHAPE_BALANCED, depth, sig],
  );
  c.watch([addr]);
  c.poke(addr);
  return { address: addr, created, signature: sig };
}

export async function vaultInfo(c: Ctx, address: string) {
  const { state, lamports } = await vaultState(c, address);
  const rent = await c.chain.conn.getMinimumBalanceForRentExemption(VAULT.LEN);
  const budget = state.shape === SHAPE_BALANCED ? 2 ** state.depth : 0;
  return {
    address, nonce: state.nonce.toString(), nextLeaf: state.nextLeaf.toString(), statefulLeft: Math.max(0, budget - Number(state.nextLeaf)),
    depth: state.depth, shape: state.shape, pubkey: hex(state.pubkey), guardian: state.guardian.toBase58(),
    lamports: String(lamports), spendableLamports: String(Math.max(0, lamports - rent)), rentReserveLamports: String(rent),
  };
}

export async function balances(c: Ctx, address: string) {
  const owner = new PublicKey(address);
  const [info, ...lists] = await Promise.all([
    vaultInfo(c, address),
    ...[TOKEN_PROGRAM, TOKEN_2022_PROGRAM].map((programId) => c.chain.conn.getParsedTokenAccountsByOwner(owner, { programId }, "confirmed")),
  ]);
  const accs = lists.flatMap((l, i) => l.value.map((a) => ({ address: a.pubkey.toBase58(), program: i === 0 ? TOKEN_PROGRAM : TOKEN_2022_PROGRAM, info: a.account.data.parsed?.info })))
    .filter((a) => a.info?.tokenAmount && a.info.mint !== WSOL_MINT.toBase58());
  // follow token accounts for deposits
  const own = accs.length;
  // Stealth: the sub-wallets' SOL and tokens are part of the one balance
  const st = (await c.db.query("SELECT 1 FROM stealth_subs WHERE vault = $1 LIMIT 1", [address])).rowCount ? await (await import("./stealth.ts")).mergeInto(c, address) : null;
  const solLamports = BigInt(info.spendableLamports) + (st?.lamports ?? 0n);
  if (st) {
    for (const t of st.tokens) accs.push({ address: t.account, program: t.program, info: { mint: t.mint, tokenAmount: { amount: t.amount.toString(), decimals: t.decimals } } });
  }
  for (const a of accs.slice(0, own))
    if ((await c.db.query("INSERT INTO token_accounts(address, vault, mint) VALUES ($1,$2,$3) ON CONFLICT (address) DO NOTHING", [a.address, address, a.info.mint])).rowCount) c.watch([a.address]);
  const mints = [...new Set(accs.map((a) => a.info.mint as string))];
  const [meta, prices] = await Promise.all([
    c.market.tokens(mints).catch(() => new Map<string, TokenInfo>()),
    c.market.prices([WSOL_MINT.toBase58(), ...mints]).catch(() => new Map<string, number>()),
  ]);
  const solPrice = prices.get(WSOL_MINT.toBase58()) ?? null;
  const solUsd = solPrice === null ? null : (Number(solLamports) / 1e9) * solPrice;
  const byMint = new Map<string, { mint: string; amount: bigint; decimals: number; accounts: string[]; program: string }>();
  for (const a of accs) {
    const x = byMint.get(a.info.mint) ?? { mint: a.info.mint, amount: 0n, decimals: a.info.tokenAmount.decimals, accounts: [] as string[], program: a.program.toBase58() };
    x.amount += BigInt(a.info.tokenAmount.amount);
    x.accounts.push(a.address);
    byMint.set(a.info.mint, x);
  }
  const tokens = [...byMint.values()].map((t) => {
    const m = meta.get(t.mint);
    const price = prices.get(t.mint) ?? m?.priceUsd ?? null;
    const ui = Number(t.amount) / 10 ** t.decimals;
    return {
      mint: t.mint, amount: t.amount.toString(), decimals: t.decimals, uiAmount: ui, tokenProgram: t.program, accounts: t.accounts,
      symbol: m?.symbol ?? null, name: m?.name ?? null, icon: m?.icon ?? null, priceUsd: price, usd: price === null ? null : ui * price,
    };
  }).sort((a, b) => (b.usd ?? -1) - (a.usd ?? -1));
  const totalUsd = (solUsd ?? 0) + tokens.reduce((s, t) => s + (t.usd ?? 0), 0);
  return { vault: info, sol: { lamports: solLamports.toString(), priceUsd: solPrice, usd: solUsd }, tokens, totalUsd };
}

export async function sessions(c: Ctx, address: string) {
  const P = c.chain.program;
  const list = await c.chain.conn.getProgramAccounts(P.programId, {
    commitment: "confirmed",
    filters: [{ dataSize: SESSION.LEN }, { memcmp: { offset: 0, bytes: bs58.encode([DISC.SESSION]) } }, { memcmp: { offset: SESSION.VAULT, bytes: address } }],
  });
  const now = Math.floor(Date.now() / 1000);
  return list.map(({ pubkey, account }) => {
    const s = decodeSession(account.data);
    return {
      address: pubkey.toBase58(), key: s.key.toBase58(), rules: rulesToJson(s.rules), expired: Number(s.rules.expiresAt) <= now,
      dailyLeftLamports: dailyLeft(s, now).toString(), spentTodayLamports: (s.day === BigInt(Math.floor(now / 86400)) ? s.spentToday : 0n).toString(),
      volumeLamports: s.volume.toString(), trades: Number(s.trades),
    };
  });
}

export async function history(c: Ctx, address: string, q: { before?: number; limit?: number; kind?: string }) {
  const limit = Math.min(Math.max(q.limit ?? 50, 1), 200);
  const args: unknown[] = [address, limit];
  let where = "vault = $1";
  if (q.before) { args.push(q.before); where += ` AND id < $${args.length}`; }
  if (q.kind) { args.push(q.kind); where += ` AND kind = $${args.length}`; }
  const { rows } = await c.db.query(`SELECT * FROM events WHERE ${where} ORDER BY COALESCE(block_time, created_at) DESC, id DESC LIMIT $2`, args);
  return {
    items: rows.map((r) => ({
      id: Number(r.id), kind: r.kind, ok: r.ok, signature: r.sig, mint: r.mint, amount: r.amount, solAmount: r.sol_amount, side: r.side, fee: r.fee,
      sessionKey: r.session_key, counterparty: r.counterparty, error: r.error, slot: r.slot === null ? null : Number(r.slot), time: new Date(r.block_time ?? r.created_at).toISOString(),
    })),
    next: rows.length === limit ? Number(rows[rows.length - 1].id) : null,
  };
}

/**
 * Positions from indexed swaps: average-cost basis in SOL. Unrealized PnL uses the current
 * price, so for illiquid tokens it is an estimate (shown as such in the UI).
 */
export async function positions(c: Ctx, address: string) {
  const { rows } = await c.db.query(
    `SELECT mint,
       SUM(CASE WHEN side='buy' THEN amount ELSE 0 END) AS bought, SUM(CASE WHEN side='buy' THEN sol_amount ELSE 0 END) AS sol_in,
       SUM(CASE WHEN side='sell' THEN amount ELSE 0 END) AS sold, SUM(CASE WHEN side='sell' THEN sol_amount ELSE 0 END) AS sol_out,
       SUM(fee) AS fees, COUNT(*) AS trades
     FROM events WHERE vault = $1 AND kind = 'swap' AND ok GROUP BY mint`, [address]);
  if (!rows.length) return { positions: [] };
  const bal = await balances(c, address);
  const solPrice = bal.sol.priceUsd;
  return {
    positions: rows.map((r) => {
      const bought = Number(r.bought), sold = Number(r.sold), solIn = Number(r.sol_in), solOut = Number(r.sol_out);
      const avg = bought > 0 ? solIn / bought : 0; // lamports per raw unit
      const realized = solOut - avg * sold;
      const t = bal.tokens.find((x) => x.mint === r.mint);
      // only what was bought through trading carries a cost basis (deposits do not)
      const held = Math.min(t ? Number(t.amount) : 0, Math.max(0, bought - sold));
      const valueLamports = t?.priceUsd != null && solPrice ? ((held / 10 ** t.decimals) * t.priceUsd / solPrice) * 1e9 : null;
      const unrealized = valueLamports === null ? null : valueLamports - avg * held;
      return {
        mint: r.mint, symbol: t?.symbol ?? null, icon: t?.icon ?? null, decimals: t?.decimals ?? null, amount: String(held), trades: Number(r.trades),
        costBasisLamports: Math.round(avg * held), valueLamports: valueLamports === null ? null : Math.round(valueLamports),
        realizedPnlLamports: Math.round(realized), unrealizedPnlLamports: unrealized === null ? null : Math.round(unrealized),
        feesLamports: Number(r.fees ?? 0),
      };
    }),
  };
}
