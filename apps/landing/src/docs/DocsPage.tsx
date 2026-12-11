/* Documentation pages (enshrinc.com/docs): the landing page's frame, header and footer style,
   a sidebar from docs/user/SUMMARY.md and the page rendered from Markdown at build time.
   Prerendered to static HTML; the only client code is the menu toggle (src/docs/client.ts). */
import { Logo } from '@/components/brand'
import { APP_URL, GITHUB_URL, VERIFY_URL, EXPLORER_URL, X_URL } from '@/components/frame'

export type DocLink = { slug: string; title: string }
export type DocGroup = { title: string | null; items: DocLink[] }
export type Doc = { slug: string; title: string; html: string; group: string | null; toc: { id: string; text: string }[]; source: string; description: string }

const href = (slug: string) => (slug ? `/docs/${slug}/` : '/docs/')
const XIcon = () => <svg viewBox="0 0 24 24" className="size-4" fill="currentColor" aria-hidden><path d="M18.244 2.25h3.308l-7.227 8.26 8.502 11.24H16.17l-5.214-6.817L4.99 21.75H1.68l7.73-8.835L1.254 2.25H8.08l4.713 6.231zm-1.161 17.52h1.833L7.084 4.126H5.117z" /></svg>

function Sidebar({ nav, slug }: { nav: DocGroup[]; slug: string }) {
  return (
    <nav aria-label="Documentation" className="flex flex-col gap-6 text-[14px]">
      {nav.map((g, i) => (
        <div key={i}>
          {g.title && <p className="eyebrow mb-2 text-muted-foreground">{g.title}</p>}
          <ul className="flex flex-col">
            {g.items.map(l => (
              <li key={l.slug}>
                <a href={href(l.slug)} aria-current={l.slug === slug ? 'page' : undefined}
                  className={`-ml-px block border-l py-1.5 pl-3 leading-5 transition-colors ${l.slug === slug ? 'border-brand font-medium text-brand' : 'border-line text-soft hover:border-ink/40 hover:text-ink'}`}>{l.title}</a>
              </li>
            ))}
          </ul>
        </div>
      ))}
    </nav>
  )
}

export function DocsPage({ doc, nav }: { doc: Doc; nav: DocGroup[] }) {
  const flat = nav.flatMap(g => g.items)
  const i = flat.findIndex(l => l.slug === doc.slug)
  const prev = flat[i - 1], next = flat[i + 1]
  const link = 'text-[14px] text-soft transition-colors hover:text-ink'
  return (
    <div className="dots min-h-screen overflow-x-clip">
      <div className="frame relative mx-3 border-x border-line bg-background md:mx-[88px]">
        <div className="relative mx-auto max-w-[1200px] border-line md:border-x">
          <header className="sticky top-0 z-50 border-b border-line bg-background/90 backdrop-blur-md">
            <div className="flex h-[62px] items-center justify-between gap-4 px-5 md:px-6">
              <div className="flex items-center gap-3">
                <a href="/" aria-label="Enshrinc home"><Logo /></a>
                <span className="h-4 w-px bg-line" aria-hidden />
                <a href="/docs/" className="text-[14px] font-medium text-ink">Docs</a>
              </div>
              <div className="flex items-center gap-3">
                <a href="/" className="hidden text-[14px] text-soft hover:text-ink sm:inline">Home</a>
                <a href={X_URL} target="_blank" rel="noreferrer" aria-label="Enshrinc on X" title="Enshrinc on X" className="btn btn-light btn-sm w-9 px-0"><XIcon /></a>
                <a href={APP_URL} className="btn btn-primary btn-sm hidden sm:inline-flex">Open app</a>
                <button id="docs-menu" className="grid size-9 place-items-center rounded-md lg:hidden" aria-label="Menu" aria-expanded="false" aria-controls="docs-nav">
                  <svg viewBox="0 0 24 24" className="size-5" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden><path d="M4 6h16M4 12h16M4 18h16" /></svg>
                </button>
              </div>
            </div>
            <div id="docs-nav" hidden className="max-h-[calc(100dvh-62px)] overflow-y-auto border-t border-line px-5 py-5 lg:hidden">
              <Sidebar nav={nav} slug={doc.slug} />
              <a href={APP_URL} className="btn btn-primary mt-5 w-full">Open app</a>
            </div>
          </header>

          <div className="grid lg:grid-cols-[240px_minmax(0,1fr)] xl:grid-cols-[240px_minmax(0,1fr)_200px]">
            <aside className="hidden border-r border-line lg:block">
              <div className="sticky top-[62px] max-h-[calc(100vh-62px)] overflow-y-auto px-6 py-8"><Sidebar nav={nav} slug={doc.slug} /></div>
            </aside>
            <main className="min-w-0 px-5 py-10 md:px-12 md:py-14">
              {doc.group && <p className="eyebrow text-brand">// {doc.group}</p>}
              <article className="doc mt-3" dangerouslySetInnerHTML={{ __html: doc.html }} />
              <div className="mt-14 grid gap-3 border-t border-line pt-8 sm:grid-cols-2">
                {prev ? <a href={href(prev.slug)} className="group rounded-md border border-line p-4 transition-colors hover:border-brand"><span className="text-[12px] text-muted-foreground">← Previous</span><span className="mt-1 block text-[15px] text-ink group-hover:text-brand">{prev.title}</span></a> : <span />}
                {next && <a href={href(next.slug)} className="group rounded-md border border-line p-4 text-right transition-colors hover:border-brand"><span className="text-[12px] text-muted-foreground">Next →</span><span className="mt-1 block text-[15px] text-ink group-hover:text-brand">{next.title}</span></a>}
              </div>
              <p className="mt-8 text-[13px] text-muted-foreground"><a className="underline underline-offset-2 hover:text-ink" href={`${GITHUB_URL}/blob/main/docs/user/${doc.source}`} target="_blank" rel="noreferrer">Edit this page on GitHub</a></p>
            </main>
            {doc.toc.length > 1 && (
              <aside className="hidden border-l border-line xl:block">
                <div className="sticky top-[62px] px-5 py-14">
                  <p className="eyebrow mb-3 text-muted-foreground">On this page</p>
                  <ul className="flex flex-col gap-2 text-[13px]">{doc.toc.map(t => <li key={t.id}><a href={`#${t.id}`} className="text-soft hover:text-ink">{t.text}</a></li>)}</ul>
                </div>
              </aside>
            )}
          </div>

          <footer className="relative overflow-hidden border-t border-line">
            <div className="relative grid gap-10 px-6 pb-12 pt-10 sm:grid-cols-2 md:grid-cols-[1.4fr_1fr_1fr_1fr]">
              <div>
                <a href="/" aria-label="Enshrinc home"><Logo /></a>
                <p className="mt-4 text-[14px] text-soft">© 2026 Enshrinc contributors · MIT</p>
                <p className="mt-2 max-w-[320px] text-[13px] leading-5 text-muted-foreground">Not financial advice. Smart contracts carry risk; an external audit is on the roadmap.</p>
              </div>
              <div>
                <p className="eyebrow">Product</p>
                <ul className="mt-4 space-y-2.5">
                  {[['Features', '/#features'], ['How it works', '/#how'], ['Tiers', '/#tiers'], ['FAQ', '/#faq']].map(([t, u]) => <li key={t}><a href={u} className={link}>{t}</a></li>)}
                </ul>
              </div>
              <div>
                <p className="eyebrow">Resources</p>
                <ul className="mt-4 space-y-2.5">
                  {([['Open app', APP_URL], ['User guide', '/docs/'], ['GitHub', GITHUB_URL], ['Verified build', VERIFY_URL], ['Program on Explorer', EXPLORER_URL]] as const).map(([t, u]) => <li key={t}><a href={u} {...(u.startsWith('http') && u !== APP_URL ? { target: '_blank', rel: 'noreferrer' } : {})} className={link}>{t}</a></li>)}
                </ul>
              </div>
              <div>
                <p className="eyebrow">Community</p>
                <ul className="mt-4 space-y-2.5">
                  <li><a href={X_URL} target="_blank" rel="noreferrer" className={link}>X (Twitter) · @Enshrinc</a></li>
                  <li><a href={`${GITHUB_URL}/blob/main/SECURITY.md`} target="_blank" rel="noreferrer" className={link}>Report a vulnerability</a></li>
                </ul>
              </div>
            </div>
          </footer>
        </div>
      </div>
    </div>
  )
}
