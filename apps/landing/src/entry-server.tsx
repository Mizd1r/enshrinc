import { renderToString } from 'react-dom/server'
import App from './App'
import { DocsPage, type Doc, type DocGroup } from './docs/DocsPage'

export function render() {
  return renderToString(<App />)
}

export function renderDoc(doc: Doc, nav: DocGroup[]) {
  return renderToString(<DocsPage doc={doc} nav={nav} />)
}
