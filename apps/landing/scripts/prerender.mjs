// Renders App to static HTML and injects it into dist/index.html, so the page
// paints before any JS runs. Run after `vite build` and the SSR build.
import { readFileSync, writeFileSync, rmSync } from 'node:fs'
import { pathToFileURL } from 'node:url'
import path from 'node:path'

const root = path.resolve(import.meta.dirname, '..')
const { render } = await import(pathToFileURL(path.join(root, 'dist-ssr/entry-server.js')).href)
const file = path.join(root, 'dist/index.html')
const html = readFileSync(file, 'utf8')
if (!html.includes('<div id="root"></div>')) throw new Error('root placeholder not found')
writeFileSync(file, html.replace('<div id="root"></div>', `<div id="root">${render()}</div>`))
rmSync(path.join(root, 'dist-ssr'), { recursive: true, force: true })
console.log('prerendered', file)
