// Privy is login only: no money moves through it. Solana-only, with an embedded Solana wallet
// created on login; that wallet is the vault guardian (revoke keys, co-sign slot reservations).
import { useEffect, useMemo, type ReactNode } from "react";
import { PrivyProvider, usePrivy } from "@privy-io/react-auth";
import { toSolanaWalletConnectors, useWallets, useSignTransaction } from "@privy-io/react-auth/solana";
import { AccountCtx, type Account } from "./account.tsx";
import { setAuth } from "./api.ts";

const APP_ID = import.meta.env.VITE_PRIVY_APP_ID as string;
const connectors = toSolanaWalletConnectors({ shouldAutoConnect: true });

function Bridge({ children }: { children: ReactNode }) {
  const { ready, authenticated, login, logout, getAccessToken, user } = usePrivy();
  const { wallets, ready: walletsReady } = useWallets();
  const { signTransaction } = useSignTransaction();
  useEffect(() => { setAuth(async () => { const t = await getAccessToken(); return t ? `Bearer ${t}` : null; }); }, [getAccessToken]);
  const acc = useMemo<Account>(() => {
    const ws = [...wallets].sort((a, b) => Number(b.standardWallet?.name === "Privy") - Number(a.standardWallet?.name === "Privy"));
    return {
      ready, authenticated, login: () => login(), logout: () => logout(), walletsReady,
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
        appearance: { theme: document.documentElement.classList.contains("dark") ? "dark" : "light", accentColor: "#7C42FA", walletChainType: "solana-only", logo: "/logo.svg", landingHeader: "Log in to Enshrinc" },
        embeddedWallets: { solana: { createOnLogin: "all-users" }, ethereum: { createOnLogin: "off" } },
        externalWallets: { solana: { connectors } },
      }}
    >
      <Bridge>{children}</Bridge>
    </PrivyProvider>
  );
}
