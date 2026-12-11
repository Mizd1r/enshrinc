# Enshrinc app — design prototype

Clickable design of the wallet app (DASHBOARD-SPEC, CMP-1114). Demo data only; the coder ports the
screens onto `apps/web`, where the logic and API already live.

- Stack: Vite + React + Tailwind v4 + **BoardUI Pro** (components in `components/`, tokens in `styles/`).
- Home copies the owner's reference dashboard (layout, icons, neutrals); accent = brand `#7C42FA`
  (accent ramp in `styles/theme.css`), fonts = Syne (display) + Geist (UI).
- App surfaces (`--app-*` in `src/app.css`): grey ground, white panel, grey trays holding white tiles.
  Dark mode flips them (sun/moon in the header).

```bash
npm install
npm run dev     # http://127.0.0.1:5194
npm run build
```

## Map
- `src/screens/`: home, trade, keys, history, tier, security, login, onboarding, launch, lend, stealth
- `src/flows/flows.tsx`: Receive, Send / Withdraw, Unlock, SHRINCS signing stepper (`useFlows().sign(...)`)
- `src/ui/shell.tsx`: header nav, mobile tab bar, global banners (view only, paused, offline, admin preview),
  **Design states** panel to flip every global state without a backend
- `src/lib/store.tsx`: routes (hash) and sample data shapes
