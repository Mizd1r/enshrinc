// Swap routes for session_swap. The program CPIs into the router with the vault as signer
// and checks the balances before/after, so a route can only move the vault's input into the
// vault's output. The relayer still validates the quote so a stolen session key cannot get a
// bad price through us (the program enforces min_out against quote_out within the key's
// slippage; the quote itself comes from here, never from the client).
import { PublicKey, type AccountMeta, type AddressLookupTableAccount, type Connection, type TransactionInstruction } from "@solana/web3.js";
import { ata, WSOL_MINT, ROUTE } from "../../../packages/enshrinc-sdk/src/index.ts";

export interface RouteRequest {
  vault: PublicKey;
  wsolPda: PublicKey;
  vaultToken: PublicKey;
  mint: PublicKey;
  tokenProgram: PublicKey;
  side: "buy" | "sell";
  amountIn: bigint;
  slippageBps: number;
  /** ROUTE bitmask the key and the admin settings allow for this trade. */
  routes: number;
}
export interface Route {
  route: number; // ROUTE.*
  routeKeys: AccountMeta[];
  routeData: Uint8Array;
  luts: AddressLookupTableAccount[];
  quoteOut: bigint;
  priceImpactPct: number;
  labels: string[];
  cu: number;
  /** Extra instructions before session_swap and the rent they cost the relayer. */
  pre?: TransactionInstruction[];
  preLamports?: number;
}
export interface RouteBuilder {
  build(r: RouteRequest): Promise<Route>;
}

/** Strictest min_out the program accepts for this quote and slippage (rounded up). */
export function minOutFor(quoteOut: bigint, slippageBps: number) {
  const num = quoteOut * BigInt(10_000 - slippageBps);
  return (num + 9_999n) / 10_000n;
}

/**
 * Jupiter v6 via swap-instructions with userPublicKey = vault and no SOL wrapping:
 * buy  = temp wSOL PDA -> vault token account,
 * sell = vault token account -> temp wSOL PDA.
 * Jupiter assumes the user's wSOL ATA as the SOL leg; we swap it for the PDA.
 */
export function jupiterRouter(base: string, apiKey: string, conn: Connection): RouteBuilder {
  const headers: Record<string, string> = { "content-type": "application/json", ...(apiKey ? { "x-api-key": apiKey } : {}) };
  const lutCache = new Map<string, { at: number; v: AddressLookupTableAccount }>();
  async function luts(addrs: string[]) {
    const out: AddressLookupTableAccount[] = [];
    for (const a of addrs) {
      const c = lutCache.get(a);
      if (c && Date.now() - c.at < 600_000) { out.push(c.v); continue; }
      const v = (await conn.getAddressLookupTable(new PublicKey(a))).value;
      if (!v) throw new Error(`lookup table ${a} not found`);
      lutCache.set(a, { at: Date.now(), v });
      out.push(v);
    }
    return out;
  }
  return {
    async build(r) {
      const buy = r.side === "buy";
      const [inMint, outMint] = buy ? [WSOL_MINT, r.mint] : [r.mint, WSOL_MINT];
      const qs = new URLSearchParams({
        inputMint: inMint.toBase58(), outputMint: outMint.toBase58(), amount: r.amountIn.toString(), slippageBps: String(r.slippageBps),
        swapMode: "ExactIn", maxAccounts: "36", restrictIntermediateTokens: "true",
      });
      const qr = await fetch(`${base}/swap/v1/quote?${qs}`, { headers, signal: AbortSignal.timeout(8000) });
      const quote: any = await qr.json().catch(() => ({}));
      if (!qr.ok || !quote.outAmount) throw new Error(`no route: ${String(quote.error ?? quote.errorCode ?? qr.status).slice(0, 160)}`);
      const sr = await fetch(`${base}/swap/v1/swap-instructions`, {
        method: "POST", headers, signal: AbortSignal.timeout(10_000),
        body: JSON.stringify({
          quoteResponse: quote, userPublicKey: r.vault.toBase58(), wrapAndUnwrapSol: false, useSharedAccounts: true,
          destinationTokenAccount: (buy ? r.vaultToken : r.wsolPda).toBase58(), dynamicComputeUnitLimit: false, skipUserAccountsRpcCalls: true,
        }),
      });
      const si: any = await sr.json().catch(() => ({}));
      if (!sr.ok || !si.swapInstruction) throw new Error(`swap-instructions: ${String(si.error ?? sr.status).slice(0, 160)}`);
      const ix = si.swapInstruction;
      if (ix.programId !== "JUP6LkbZbjS1jKKwapdHNy74zcZ3tLUZoi5QNyVTaV4") throw new Error("unexpected router program");
      const routeKeys = substituteWsol(ix.accounts, r.vault, r.wsolPda);
      return {
        route: ROUTE.JUPITER, routeKeys, routeData: Buffer.from(ix.data, "base64"), luts: await luts(si.addressLookupTableAddresses ?? []),
        quoteOut: BigInt(quote.outAmount), priceImpactPct: Math.abs(Number(quote.priceImpactPct ?? 0)) * 100,
        labels: (quote.routePlan ?? []).map((p: any) => String(p.swapInfo?.label ?? "?").slice(0, 32)), cu: 600_000,
      };
    },
  };
}

/** Replace the vault's wSOL ATA (Jupiter's assumed SOL leg) with the temp wSOL PDA. */
export function substituteWsol(accounts: { pubkey: string; isSigner: boolean; isWritable: boolean }[], vault: PublicKey, wsolPda: PublicKey): AccountMeta[] {
  const vaultWsolAta = ata(vault, WSOL_MINT).toBase58();
  return accounts.map((a) => ({
    pubkey: a.pubkey === vaultWsolAta ? wsolPda : new PublicKey(a.pubkey),
    isSigner: a.isSigner, isWritable: a.isWritable || a.pubkey === vaultWsolAta,
  }));
}
