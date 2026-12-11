// Test stand-in for the Jito block engine: takes the bundle-only sendTransaction call and forwards
// it to the local validator, so e2e runs exercise the real Jito path (tip ix, simulate, send, rebroadcast).
import { PublicKey, SystemProgram, type Connection, type TransactionInstruction } from "@solana/web3.js";
import { JITO_TIP_ACCOUNTS } from "../src/chain.ts";

export function localJito(conn: Connection) {
  const stats = { sends: 0 };
  const fetchImpl = (async (url: string, init: any) => {
    if (!String(url).endsWith("/api/v1/transactions?bundleOnly=true")) return new Response("not found", { status: 404 });
    const body = JSON.parse(init.body);
    stats.sends++;
    try {
      const sig = await conn.sendRawTransaction(Buffer.from(body.params[0], "base64"), { skipPreflight: true, maxRetries: 0 });
      return new Response(JSON.stringify({ jsonrpc: "2.0", id: 1, result: sig }), { status: 200 });
    } catch (e: any) {
      return new Response(JSON.stringify({ jsonrpc: "2.0", id: 1, error: { code: -32602, message: String(e?.message ?? e) } }), { status: 400 });
    }
  }) as typeof fetch;
  return { fetchImpl, urls: ["https://jito.local"], stats };
}

/** Tip accounts don't exist on a fresh validator; a tip below rent would fail, so pre-fund them. */
export const fundTipAccounts = (from: PublicKey, lamports = 1_000_000): TransactionInstruction[] =>
  JITO_TIP_ACCOUNTS.map((a) => SystemProgram.transfer({ fromPubkey: from, toPubkey: new PublicKey(a), lamports }));
