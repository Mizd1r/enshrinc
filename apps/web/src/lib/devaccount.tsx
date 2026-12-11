// Local test login (vite --mode localnet only): a throwaway keypair stands in for the Privy
// wallet and the API runs with DEV_AUTH=1. Never part of a production build.
import { useMemo, useState, type ReactNode } from "react";
import { ed25519 } from "@noble/curves/ed25519";
import bs58 from "bs58";
import { AccountCtx, type Account } from "./account.tsx";
import { setAuth } from "./api.ts";

function devKey(): Uint8Array {
  const k = new URLSearchParams(location.search).get("devkey") ?? sessionStorage.getItem("devkey") ?? (import.meta.env.VITE_DEV_GUARDIAN as string | undefined);
  let seed: Uint8Array;
  if (k) seed = bs58.decode(k).slice(0, 32);
  else { seed = ed25519.utils.randomPrivateKey(); }
  sessionStorage.setItem("devkey", bs58.encode(seed));
  return seed;
}

export default function DevAccount({ children }: { children: ReactNode }) {
  const [seed] = useState(devKey);
  const [authed, setAuthed] = useState(() => sessionStorage.getItem("devauth") === "1");
  const address = useMemo(() => bs58.encode(ed25519.getPublicKey(seed)), [seed]);
  const user = new URLSearchParams(location.search).get("devuser") ?? sessionStorage.getItem("devuser") ?? "tester";
  sessionStorage.setItem("devuser", user);
  const lbl = new URLSearchParams(location.search).get("devlabel"); if (lbl) sessionStorage.setItem("devlabel", lbl);
  setAuth(async () => (authed ? `Dev ${user}:${address}` : null));
  const acc: Account = {
    ready: true, authenticated: authed, walletsReady: true, label: new URLSearchParams(location.search).get("devlabel") ?? sessionStorage.getItem("devlabel") ?? user,
    login: (_o?: unknown) => { sessionStorage.setItem("devauth", "1"); setAuthed(true); },
    logout: async () => { sessionStorage.removeItem("devauth"); setAuthed(false); },
    wallets: authed ? [{
      address,
      async signTransaction(tx: Uint8Array) {
        const n = tx[0];
        const msg = tx.slice(1 + 64 * n);
        const keys = msg[0] & 0x80 ? msg.slice(4) : msg.slice(3); // after prefix + header
        const count = keys[0];
        const pub = bs58.decode(address);
        for (let i = 0; i < Math.min(count, n); i++) {
          const k = keys.slice(1 + 32 * i, 33 + 32 * i);
          if (k.every((b, j) => b === pub[j])) { tx.set(ed25519.sign(msg, seed), 1 + 64 * i); return tx; }
        }
        throw new Error("test wallet is not a signer");
      },
    }] : [],
  };
  return <AccountCtx.Provider value={acc}>{children}</AccountCtx.Provider>;
}
