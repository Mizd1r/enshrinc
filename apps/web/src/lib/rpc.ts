// Read-only chain access straight from the browser (no API in between) for the checks that must
// not trust the server: the vault's nonce and next signature slot.
import { decodeVault } from "../../../../packages/enshrinc-sdk/src/index.ts";
import type { Config } from "./api.ts";

export function rpcUrl(cfg: Config) {
  const env = import.meta.env.VITE_RPC_URL as string | undefined;
  if (env) return env;
  return cfg.network === "devnet" ? "https://api.devnet.solana.com" : "https://api.mainnet-beta.solana.com";
}

export async function readVault(cfg: Config, address: string) {
  const r = await fetch(rpcUrl(cfg), {
    method: "POST", headers: { "content-type": "application/json" }, signal: AbortSignal.timeout(4000),
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "getAccountInfo", params: [address, { encoding: "base64", commitment: "confirmed" }] }),
  });
  const j = await r.json();
  const data = j?.result?.value?.data?.[0];
  if (!data) return null;
  return decodeVault(Uint8Array.from(atob(data), (c) => c.charCodeAt(0)));
}
