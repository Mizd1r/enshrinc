// Who is logged in and which Privy Solana wallet can co-sign. Two implementations share this
// context: Privy (production) and a local test signer (only in `--mode localnet` builds).
import { createContext, useContext } from "react";
import type { GuardianWallet } from "./actions.ts";

export interface Account {
  ready: boolean;
  authenticated: boolean;
  login(): void;
  logout(): Promise<void>;
  /** Solana wallets connected in Privy (embedded first). */
  wallets: GuardianWallet[];
  walletsReady: boolean;
  label: string | null;
}
export const AccountCtx = createContext<Account | null>(null);
export function useAccount() {
  const a = useContext(AccountCtx);
  if (!a) throw new Error("no account provider");
  return a;
}
