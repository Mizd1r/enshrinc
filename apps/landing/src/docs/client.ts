// Docs pages are static HTML; this only opens/closes the phone menu.
import '../index.css'
import './docs.css'

const btn = document.getElementById('docs-menu')
const nav = document.getElementById('docs-nav')
btn?.addEventListener('click', () => {
  const open = nav?.hasAttribute('hidden') ?? false
  if (open) nav?.removeAttribute('hidden'); else nav?.setAttribute('hidden', '')
  btn.setAttribute('aria-expanded', String(open))
})
