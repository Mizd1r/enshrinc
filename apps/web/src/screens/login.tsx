/* Login: one button, Privy with email + Solana wallets. Also the first paint while the Privy SDK
   loads, so the page looks ready at once and nothing shifts when Privy is ready. */
import { RiArrowRightLine, RiShieldCheckLine } from "@remixicon/react";
import { AuthFrame } from "../ui/frame.tsx";
import { Mark } from "../ui/mark.tsx";

/** A returning user (Privy session in storage) sees a splash instead of a login flash. */
export const hasSession = () => { try { return !!localStorage.getItem("privy:token") || sessionStorage.getItem("devauth") === "1"; } catch { return false; } };

export function Login({ onLogin }: { onLogin: (() => void) | null }) {
  return (
    <AuthFrame side={
      <>
        <Mark className="mb-auto mt-10 size-24 self-center text-white/90 drop-shadow-[0_0_40px_rgba(242,232,252,.5)]" />
        <p className="font-display text-[44px] font-semibold leading-[1.05]">A wallet a quantum computer can’t open.</p>
        <p className="mt-4 max-w-md text-headline-regular text-white/80">Withdrawals need a SHRINCS signature made in your browser. Session keys trade, but can never withdraw.</p>
      </>
    }>
      <div className="screen-in">
        <span className="inline-flex items-center gap-1.5 rounded-full bg-accent-100 px-3 py-1 text-caption-1-semibold text-accent-700"><RiShieldCheckLine className="size-4" />Quantum-safe wallet</span>
        <h1 className="font-display mt-5 text-[44px] font-semibold leading-[1.05] tracking-[-0.02em] text-text-primary">Log in</h1>
        <p className="mt-3 text-[19px] text-text-secondary">The first SHRINCS platform on Solana.</p>
        <button type="button" onClick={onLogin ?? undefined} disabled={!onLogin} aria-busy={!onLogin || undefined}
          className="mt-10 flex h-16 w-full items-center justify-center gap-2 rounded-full bg-accent-500 text-[18px] text-white transition-colors duration-150 hover:bg-accent-600 disabled:cursor-wait disabled:opacity-80">
          {onLogin ? <>Log in <RiArrowRightLine className="size-5" /></> : <><span aria-hidden className="size-5 animate-spin rounded-full border-2 border-white/40 border-t-white" />Log in</>}
        </button>
        <ul className="mt-10 flex flex-col gap-3 text-body-regular text-text-secondary">
          {["Your login only identifies you. Money never moves through it.", "Your 24 words never leave this browser.", "Network fees for withdrawals and trades are paid by Enshrinc."].map((t) => (
            <li key={t} className="flex gap-3"><span className="mt-2 size-1.5 shrink-0 rounded-full bg-accent-500" />{t}</li>
          ))}
        </ul>
      </div>
    </AuthFrame>
  );
}
