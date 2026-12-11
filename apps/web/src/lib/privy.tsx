// Privy is login only: no money moves through it. Solana-only, with an embedded Solana wallet
// created on login; that wallet is the vault guardian (revoke keys, co-sign slot reservations).
import { useEffect, useMemo, type ReactNode } from "react";
import { PrivyProvider, usePrivy, type WalletListEntry } from "@privy-io/react-auth";
import { toSolanaWalletConnectors, useWallets, useSignTransaction } from "@privy-io/react-auth/solana";
import { AccountCtx, type Account } from "./account.tsx";
import { setAuth } from "./api.ts";
import type { LoginOpts } from "../screens/login.tsx";
import { isDark } from "./theme.ts";

const APP_ID = import.meta.env.VITE_PRIVY_APP_ID as string;
const connectors = toSolanaWalletConnectors({ shouldAutoConnect: true });
/** Installed Solana wallets first (wallet-standard), then the big three (install / mobile deep link). */
const SOLANA_WALLETS: WalletListEntry[] = ["detected_solana_wallets", "phantom", "solflare", "backpack"];

function Bridge({ children }: { children: ReactNode }) {
  const { ready, authenticated, login, logout, getAccessToken, user } = usePrivy();
  const { wallets, ready: walletsReady } = useWallets();
  const { signTransaction } = useSignTransaction();
  useEffect(() => { setAuth(async () => { const t = await getAccessToken(); return t ? `Bearer ${t}` : null; }); }, [getAccessToken]);
  const acc = useMemo<Account>(() => {
    const ws = [...wallets].sort((a, b) => Number(b.standardWallet?.name === "Privy") - Number(a.standardWallet?.name === "Privy"));
    return {
      ready, authenticated,
      login: (o?: LoginOpts) => login(!o ? undefined : o.method === "wallet" ? { loginMethods: ["wallet"], walletChainType: "solana-only" } : { loginMethods: ["email"], prefill: o.email ? { type: "email", value: o.email } : undefined }), logout: () => logout(), walletsReady,
      label: user?.email?.address ?? user?.google?.email ?? user?.twitter?.username ?? (user?.wallet?.address ? `${user.wallet.address.slice(0, 4)}…${user.wallet.address.slice(-4)}` : null),
      wallets: ws.map((w) => ({
        address: w.address,
        async signTransaction(bytes: Uint8Array) {
          const r = await signTransaction({ transaction: bytes, wallet: w });
          return r.signedTransaction;
        },
        async signAllTransactions(txs: Uint8Array[]) {
          const r = await signTransaction(...txs.map((transaction) => ({ transaction, wallet: w })));
          return r.map((x) => x.signedTransaction);
        },
      })),
    };
  }, [ready, authenticated, login, logout, wallets, walletsReady, signTransaction, user]);
  return <AccountCtx.Provider value={acc}>{children}</AccountCtx.Provider>;
}

export default function PrivyAccount({ children }: { children: ReactNode }) {
  return (
    <PrivyProvider
      appId={APP_ID}
      config={{
        loginMethods: ["email", "wallet"],
        // Solana only. Without an explicit walletList Privy shows the WalletConnect explorer
        // (~180 mostly-EVM wallets: 1inch, MetaMask, …) even in solana-only mode.
        appearance: {
          theme: isDark() ? "dark" : "light", accentColor: "#7C42FA", logo: isDark() ? "/logo.svg" : "/logo-light.svg", landingHeader: "Log in to Enshrinc",
          walletChainType: "solana-only", walletList: SOLANA_WALLETS, showWalletLoginFirst: false,
        },
        embeddedWallets: { solana: { createOnLogin: "all-users" }, ethereum: { createOnLogin: "off" } },
        externalWallets: { solana: { connectors }, walletConnect: { enabled: false } },
      }}
    >
      <Bridge>{children}</Bridge>
    </PrivyProvider>
  );
}
