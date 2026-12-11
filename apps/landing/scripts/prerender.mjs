// Renders App to static HTML and injects it into dist/index.html, so the page
// paints before any JS runs. Then builds the docs (enshrinc.com/docs) from docs/user:
// SUMMARY.md gives the sidebar, every page is Markdown rendered here (GitBook hint
// blocks included) and written to dist/docs/<slug>/index.html from the docs.html template.
// Run after `vite build` and the SSR build.
import { readFileSync, writeFileSync, rmSync, mkdirSync } from 'node:fs'
import { pathToFileURL } from 'node:url'
import path from 'node:path'
import { Marked } from 'marked'

const root = path.resolve(import.meta.dirname, '..')
const { render, renderDoc } = await import(pathToFileURL(path.join(root, 'dist-ssr/entry-server.js')).href)
const file = path.join(root, 'dist/index.html')
const html = readFileSync(file, 'utf8')
if (!html.includes('<div id="root"></div>')) throw new Error('root placeholder not found')
writeFileSync(file, html.replace('<div id="root"></div>', `<div id="root">${render()}</div>`))
console.log('prerendered', file)

/* ── docs ─────────────────────────────────────────────────────────────── */
/** marked output is HTML-escaped; text that gets escaped again (meta tags, TOC) needs plain text */
const unent = (t) => t.replace(/&#39;|&quot;|&lt;|&gt;|&amp;/g, (m) => ({ '&#39;': "'", '&quot;': '"', '&lt;': '<', '&gt;': '>', '&amp;': '&' })[m])
const SRC = path.resolve(root, '../../docs/user')
const SITE = 'https://enshrinc.com'
const slugOf = (md) => md.replace(/(^|\/)README\.md$/, '').replace(/\.md$/, '')
const esc = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')
const idOf = (s) => s.toLowerCase().replace(/<[^>]+>/g, '').replace(/&[a-z]+;/g, '').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '')

// sidebar from SUMMARY.md
const nav = []
let group = { title: null, items: [] }
for (const line of readFileSync(path.join(SRC, 'SUMMARY.md'), 'utf8').split('\n')) {
  const h = /^##\s+(.+)/.exec(line)
  if (h) { if (group.items.length) nav.push(group); group = { title: h[1].trim(), items: [] }; continue }
  const l = /^\s*\*\s+\[(.+?)\]\((.+?)\)/.exec(line)
  if (l) group.items.push({ slug: slugOf(l[2]), title: l[1], md: l[2], group: group.title })
}
if (group.items.length) nav.push(group)
const pages = nav.flatMap((g) => g.items)
const known = new Set(pages.map((p) => p.md))

const template = readFileSync(path.join(root, 'dist/docs.html'), 'utf8')
for (const p of pages) {
  const dir = path.posix.dirname(p.md)
  let md = readFileSync(path.join(SRC, p.md), 'utf8')
  // GitBook hint blocks → <div class="hint hint-<style>">…</div> (inner Markdown kept)
  md = md.replace(/\{%\s*hint\s+style="(\w+)"\s*%\}([\s\S]*?)\{%\s*endhint\s*%\}/g, (_, s, body) => `<div class="hint hint-${s}">\n\n${body.trim()}\n\n</div>`)
  const toc = []
  const marked = new Marked({
    gfm: true,
    renderer: {
      heading({ tokens, depth }) {
        const text = this.parser.parseInline(tokens)
        const id = idOf(text)
        if (depth === 2) toc.push({ id, text: unent(text.replace(/<[^>]+>/g, '')) })
        return `<h${depth} id="${id}">${text}</h${depth}>\n`
      },
      link({ href, title, tokens }) {
        const text = this.parser.parseInline(tokens)
        let url = href
        if (!/^[a-z]+:/i.test(href) && !href.startsWith('#')) {
          const [f, hash] = href.split('#')
          const target = path.posix.normalize(path.posix.join(dir, f))
          if (!known.has(target)) throw new Error(`${p.md}: link to unknown page ${href}`)
          const s = slugOf(target)
          url = `/docs/${s ? s + '/' : ''}${hash ? '#' + hash : ''}`
        }
        const ext = /^https?:/.test(url) && !url.startsWith(SITE)
        return `<a href="${esc(url)}"${title ? ` title="${esc(title)}"` : ''}${ext ? ' target="_blank" rel="noreferrer"' : ''}>${text}</a>`
      },
    },
  })
  const body = marked.parse(md)
  const h1 = unent(/<h1[^>]*>(.*?)<\/h1>/.exec(body)?.[1]?.replace(/<[^>]+>/g, '') ?? p.title)
  const firstP = /<p>([\s\S]*?)<\/p>/.exec(body)?.[1]?.replace(/<[^>]+>/g, '').replace(/\s+/g, ' ').trim() ?? ''
  const plain = unent(firstP)
  const description = plain.length > 155 ? plain.slice(0, 152).replace(/\s\S*$/, '') + '…' : plain
  const doc = { slug: p.slug, title: p.title, html: body, group: p.group, toc, source: p.md, description }
  const page = template
    .replaceAll('%TITLE%', esc(`${h1} · Enshrinc docs`))
    .replaceAll('%DESCRIPTION%', esc(description || 'Enshrinc user guide'))
    .replaceAll('%CANONICAL%', `${SITE}/docs/${p.slug ? p.slug + '/' : ''}`)
    .replace('<div id="root"></div>', `<div id="root">${renderDoc(doc, nav.map((g) => ({ title: g.title, items: g.items.map(({ slug, title }) => ({ slug, title })) })))}</div>`)
  const out = path.join(root, 'dist/docs', p.slug, 'index.html')
  mkdirSync(path.dirname(out), { recursive: true })
  writeFileSync(out, page)
}
rmSync(path.join(root, 'dist/docs.html'))
// sitemap for the landing + docs
writeFileSync(path.join(root, 'dist/sitemap.xml'), `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${[`${SITE}/`, ...pages.map((p) => `${SITE}/docs/${p.slug ? p.slug + '/' : ''}`)].map((u) => `  <url><loc>${u}</loc></url>`).join('\n')}\n</urlset>\n`)
console.log(`docs: ${pages.length} pages`)
rmSync(path.join(root, 'dist-ssr'), { recursive: true, force: true })
