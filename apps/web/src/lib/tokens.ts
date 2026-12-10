// Token metadata cache for history rows and positions (symbols/icons from the API, untrusted text).
import { api, type TokenInfo } from "./api.ts";
import { SOL_MINT } from "./format.ts";
import { useEffect, useState } from "react";

const cache = new Map<string, Promise<TokenInfo | null>>();
export function tokenInfo(mint: string) {
  if (!cache.has(mint)) cache.set(mint, api.token(mint).catch(() => null));
  return cache.get(mint)!;
}
export function useTokens(mints: (string | null | undefined)[]) {
  const [m, setM] = useState<Record<string, TokenInfo>>({});
  const key = [...new Set(mints.filter((x): x is string => !!x && x !== SOL_MINT))].sort().join(",");
  useEffect(() => {
    let live = true;
    Promise.all(key.split(",").filter(Boolean).map(async (x) => [x, await tokenInfo(x)] as const)).then((r) => {
      if (live) setM(Object.fromEntries(r.filter(([, v]) => v).map(([k, v]) => [k, v!])));
    });
    return () => { live = false; };
  }, [key]);
  return m;
}
