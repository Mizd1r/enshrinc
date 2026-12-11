# Enshrinc landing

Marketing site for enshrinc.com. Vite + React + Tailwind v4 + motion.

Design code comes from the Wyper Framer template (mirror in `~/projects/_templates/wyper`):
light `#FDFDFD` page, dotted gutters, hairline frame with `+` crosshairs, Geist body,
6px buttons with inset highlight, black middle pricing card, violet CTA block.
Brand on top: accent `#7C42FA`, Syne for display type, logos from `brand/` (copied to `public/logo`).

```bash
npm install
npm run dev      # http://127.0.0.1:5190
npm run build    # -> dist/ (static, serve with nginx): landing + docs (dist/docs/<slug>/) + sitemap.xml
```

## Where things are
- `src/components/frame.tsx`: page frame, `Rule` (hairline + crosshairs), `Reveal`, `Head`, URLs
- `src/components/dashboard-slot.tsx`: **dashboard placeholder**. Used in the hero and the dark
  feature showcase (3 variants: wallet / terminal / keys). When real screenshots exist, swap the
  `<Skeleton/>` for an `<img>`; the bezel stays.
- `src/illustrations/iso/`: hand-made isometric SVG illustrations (steps, Merkle tree, hypertree, vault)
- `src/illustrations/ui.tsx`: UI micro-illustrations built from Tailark Pro patterns
  (uptime, memory-usage, id-check, visualization, fingerprint), rewritten for Enshrinc
- `src/sections/`: page sections in order (top, features, how, why, deep, bottom)

## Tailark Pro
`components.json` has the `@tailark` registry (key comes from `TAILARK_API_KEY`, never commit it):
```bash
set -a; . ~/.secrets/tailark.env; set +a
npx shadcn@latest add @tailark/<name>
```

## Docs (enshrinc.com/docs)

Built from `docs/user` (the GitBook source) by `scripts/prerender.mjs`: `SUMMARY.md` gives the sidebar, each page is
Markdown (GitBook `{% hint %}` blocks supported) rendered into `docs.html` with `src/docs/DocsPage.tsx` (same frame,
header and footer as the landing). Relative `.md` links become `/docs/<slug>/`; a link to a missing page fails the build.
Production: nginx site `enshrinc-site` on the VPS, see docs/SERVER.md.
