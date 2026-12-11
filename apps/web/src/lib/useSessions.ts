// Session keys of the wallet (from the API) and which of them this device holds (local store).
import { useCallback, useEffect, useState } from "react";
import { api, errorText, type Session } from "./api.ts";
import { sessionKeys } from "./sessions.ts";
import type { SessionRecord } from "./store.ts";
import { useWallet } from "./wallet.tsx";

export function useSessions() {
  const w = useWallet();
  const v = w.vault!.address;
  const [items, setItems] = useState<Session[] | null>(null);
  const [local, setLocal] = useState<SessionRecord[]>([]);
  const [err, setErr] = useState<string | null>(null);
  const reload = useCallback(async () => {
    try {
      const [r, l] = await Promise.all([api.sessions(v), sessionKeys.list(v)]);
      setItems(r.items); setLocal(l); setErr(null);
    } catch (e) { setErr(errorText(e)); }
  }, [v]);
  useEffect(() => { void reload(); }, [reload]);
  return { items, local, err, reload };
}

export const ROUTE_BITS = { jupiter: 1, pumpfun: 2, pumpswap: 4 } as const;
export const routeList = (r: number) => [r & 2 && "pump.fun", r & 4 && "PumpSwap", r & 1 && "Jupiter"].filter((x): x is string => !!x);
