/* First-paint frames: login / onboarding layout and the splash. Kept apart from the
   app shell so the login screen loads without the dashboard code. */
import type { ReactNode } from "react";
import { Mark } from "./mark.tsx";
import { Fluted } from "./glass.tsx";
import { DOCS_URL } from "../lib/router.ts";

export function Logo({ onClick }: { onClick?: () => void }) {
  return (
    <a href="/" className="flex items-center gap-2.5 text-app-ink" aria-label="Enshrinc home" onClick={(e) => { if (onClick) { e.preventDefault(); onClick(); } }}>
      <Mark className="size-7 text-accent-500" />
      <span className="font-display text-[22px] font-semibold tracking-[-0.01em] sm:text-[26px]">Enshrinc</span>
    </a>
  );
}

/* ── auth frame (login, onboarding) ───────────────────────────────────── */

export function AuthFrame({ children, side, top }: { children: ReactNode; side?: ReactNode; top?: ReactNode }) {
  return (
    <div className="grid min-h-dvh bg-app-ground p-3 lg:grid-cols-[1fr_1.05fr] lg:gap-3">
      <div className="flex flex-col rounded-[36px] bg-app-panel px-6 py-6 sm:px-12">
        <div className="flex items-center justify-between gap-3"><Logo />{top}</div>
        <main className="mx-auto flex w-full max-w-[460px] flex-1 flex-col justify-center py-10">{children}</main>
        <p className="text-caption-1-regular text-text-secondary">Enshrinc — the first SHRINCS platform on Solana · <a className="underline underline-offset-2 hover:text-text-primary" href={DOCS_URL} target="_blank" rel="noopener noreferrer">User guide</a></p>
      </div>
      <div className="relative hidden overflow-hidden rounded-[36px] lg:block" aria-hidden={!side}>
        <Fluted ribs={20} />
        <div aria-hidden className="absolute inset-x-0 bottom-0 h-1/2 bg-gradient-to-t from-[#0a002d]/85 to-transparent" />
        <div className="relative flex h-full flex-col justify-end p-12 text-white">{side}</div>
      </div>
    </div>
  );
}

export function Splash({ text = "Loading…" }: { text?: string }) {
  return (
    <div className="grid min-h-dvh place-items-center bg-app-ground" role="main">
      <div className="flex flex-col items-center gap-4">
        <Mark className="size-12 animate-pulse text-accent-500" />
        <p className="text-body-regular text-text-secondary">{text}</p>
      </div>
    </div>
  );
}
