/* Login: layout of the Tailark "sign-up-1" block (form in the left two thirds, proof panel on the
   right). Light by default (white ground, dark text, #7C42FA accent), dark when the user picked it;
   no gradients. Every way in opens Privy: a Solana wallet or an email code.
   Also the first paint while the Privy SDK loads (prerendered into index.html), so it must not
   depend on Privy and must look the same before and after hydration. */
import { useState, type FormEvent } from "react";
import { RiWallet3Line } from "@remixicon/react";
import { Mark } from "../ui/mark.tsx";
import { DOCS_URL, GITHUB_URL } from "../lib/router.ts";

export type LoginOpts = { method: "wallet" } | { method: "email"; email?: string };

/** A returning user (Privy session in storage) sees a splash instead of a login flash. */
export const hasSession = () => { try { return !!localStorage.getItem("privy:token") || sessionStorage.getItem("devauth") === "1"; } catch { return false; } };

const btn = "inline-flex h-9 w-full shrink-0 cursor-pointer select-none items-center justify-center gap-2 whitespace-nowrap rounded-md px-4 py-2 text-sm font-medium transition-transform duration-200 focus-visible:outline-none active:scale-98 disabled:cursor-wait disabled:opacity-70 [&_svg]:pointer-events-none [&_svg]:size-4 [&_svg]:shrink-0";

function Spinner() {
  return <span aria-hidden className="size-4 animate-spin rounded-full border-2 border-current/30 border-t-current" />;
}

export function Login({ onLogin }: { onLogin: ((o?: LoginOpts) => void) | null }) {
  const [email, setEmail] = useState("");
  const busy = !onLogin;
  const submit = (e: FormEvent) => { e.preventDefault(); onLogin?.({ method: "email", email: email.trim() || undefined }); };
  return (
    <div className="min-h-dvh bg-white text-zinc-950 selection:bg-[#7C42FA]/25 dark:bg-[#07070b] dark:text-white dark:selection:bg-[#7C42FA]/40">
      <main className="grid min-h-dvh lg:grid-cols-3">
        <div className="flex flex-col items-center justify-center p-6 lg:col-span-2">
          <div className="m-auto w-full max-w-xs">
            <a href="https://enshrinc.com" aria-label="Enshrinc home" className="-ml-0.5 flex h-10 w-fit items-center gap-2.5">
              <Mark className="size-7 text-[#7C42FA] dark:text-[#9D6BFF]" />
              <span className="font-display text-[22px] font-semibold tracking-[-0.01em]">Enshrinc</span>
            </a>
            <div className="mb-10 mt-6 space-y-2">
              <h1 className="font-display text-xl font-semibold">The first SHRINCS platform on Solana</h1>
              <p className="text-sm text-zinc-600 dark:text-white/70">A quantum-safe wallet: money moves only with a SHRINCS signature made in your browser.</p>
            </div>
            <div className="space-y-5">
              <div className="space-y-3">
                <button type="button" onClick={() => onLogin?.({ method: "wallet" })} disabled={busy} aria-busy={busy || undefined}
                  className={`${btn} border border-transparent bg-white text-zinc-950 shadow-sm shadow-black/5 ring-1 ring-zinc-950/15 hover:bg-zinc-50 focus-visible:ring-2 focus-visible:ring-[#7C42FA] dark:bg-white/[0.06] dark:text-white dark:ring-white/15 dark:hover:bg-white/10 dark:focus-visible:ring-white/50`}>
                  {busy ? <Spinner /> : <img src="/sol.svg" alt="" width={16} height={16} className="size-4" />}Continue with Solana wallet
                </button>
                <p className="flex items-center justify-center gap-1.5 text-xs text-zinc-600 dark:text-white/60"><RiWallet3Line className="size-3.5" />Phantom, Solflare, Backpack and other Solana wallets</p>
              </div>
              <div className="grid grid-cols-[1fr_auto_1fr] items-center gap-3 py-3">
                <div className="h-px bg-zinc-200 dark:bg-white/10" />
                <div className="text-center text-sm text-zinc-600 dark:text-white/60">or</div>
                <div className="h-px bg-zinc-200 dark:bg-white/10" />
              </div>
              <form className="space-y-5" onSubmit={submit}>
                <div className="space-y-2.5">
                  <label htmlFor="email" className="block select-none text-sm font-medium leading-none">Email</label>
                  <input id="email" type="email" autoComplete="email" placeholder="Enter your email" value={email} onChange={(e) => setEmail(e.target.value)}
                    className="flex h-9 w-full min-w-0 rounded-md border border-transparent bg-white px-3 py-1 text-base text-zinc-950 shadow-sm shadow-black/5 outline-none ring-1 ring-zinc-950/15 transition-[color,box-shadow] placeholder:text-zinc-500 focus-visible:ring-[3px] focus-visible:ring-[#7C42FA]/45 md:text-sm dark:bg-white/5 dark:text-white dark:ring-white/10 dark:placeholder:text-white/45 dark:focus-visible:border-white/25" />
                </div>
                <button type="submit" disabled={busy} aria-busy={busy || undefined}
                  className={`${btn} border-[0.5px] border-white/10 bg-[#7C42FA] text-white shadow-md shadow-black/15 ring-1 ring-[#6a2ff0] hover:bg-[#6a2ff0] focus-visible:ring-2 focus-visible:ring-offset-2 focus-visible:ring-[#7C42FA] dark:focus-visible:ring-white dark:focus-visible:ring-offset-[#07070b]`}>
                  {busy && <Spinner />}Continue with Email
                </button>
              </form>
              <div className="pt-5 text-sm text-zinc-600 dark:text-white/65">New here? <span className="font-medium text-zinc-950 dark:text-white">The same buttons sign you up.</span></div>
            </div>
          </div>
          <div className="mx-auto mt-auto w-full max-w-5xl pt-6">
            <div className="mx-auto flex max-w-xs items-center gap-6">
              <a className="text-sm text-zinc-600 hover:text-zinc-950 dark:text-white/65 dark:hover:text-white" href={DOCS_URL} target="_blank" rel="noopener noreferrer">User guide</a>
              <a className="text-sm text-zinc-600 hover:text-zinc-950 dark:text-white/65 dark:hover:text-white" href={GITHUB_URL} target="_blank" rel="noopener noreferrer">GitHub</a>
              <a className="text-sm text-zinc-600 hover:text-zinc-950 dark:text-white/65 dark:hover:text-white" href="https://enshrinc.com">enshrinc.com</a>
            </div>
          </div>
        </div>
        <div className="h-full py-6 pr-6 max-lg:hidden">
          <div className="grid h-full grid-rows-[1fr_auto] gap-32 overflow-hidden rounded-2xl bg-zinc-50 p-12 inset-ring inset-ring-zinc-950/5 dark:bg-white/[0.03] dark:inset-ring-white/10">
            <div className="mx-auto flex max-w-xs flex-col justify-center">
              <div className="space-y-6">
                <p className="text-balance text-center text-lg">Withdrawals need a SHRINCS signature made in your browser. A quantum computer can’t forge it.</p>
                <div className="space-y-3">
                  <div className="mx-auto grid size-8 place-items-center rounded-full bg-[#7C42FA]/10 ring-1 ring-[#7C42FA]/25 dark:bg-[#7C42FA]/20 dark:ring-white/25">
                    <Mark className="size-4 text-[#7C42FA] dark:text-white" />
                  </div>
                  <div className="space-y-1">
                    <p className="text-balance text-center text-sm">Quantum-safe wallet</p>
                    <p className="text-balance text-center text-xs text-zinc-600 dark:text-white/70">Session keys trade, but can never withdraw</p>
                  </div>
                </div>
              </div>
            </div>
            <div className="mx-auto mt-4 flex max-w-xs flex-wrap justify-center gap-x-12 gap-y-10 pb-4 font-display text-lg font-semibold text-zinc-600 *:w-fit dark:text-white/75">
              <span>Solana</span><span>Jupiter</span><span>pump.fun</span><span>Phantom</span><span>Solflare</span>
            </div>
          </div>
        </div>
      </main>
    </div>
  );
}
