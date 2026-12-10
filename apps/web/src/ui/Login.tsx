// Login screen. Also the first paint while the Privy SDK loads, so the page is usable-looking at
// once and nothing shifts when Privy is ready.
import { Button } from "./kit.tsx";

/** A returning user (Privy session in storage) sees a splash instead of a login flash. */
export const hasSession = () => { try { return !!localStorage.getItem("privy:token") || sessionStorage.getItem("devauth") === "1"; } catch { return false; } };

export function Login({ onLogin }: { onLogin: (() => void) | null }) {
  return (
    <main className="login">
      <img src="/logo.svg" alt="Enshrinc" width={190} height={40} />
      <h1>The first SHRINCS platform on Solana.</h1>
      <p className="lead">A quantum-safe wallet: funds move only with a SHRINCS hash-based signature made in your browser. Trade with session keys that can never withdraw.</p>
      <Button onClick={onLogin ?? undefined} busy={!onLogin}>Log in</Button>
      <p className="muted small">Login is handled by Privy and only identifies you. Deposits come from any wallet or exchange.</p>
    </main>
  );
}
