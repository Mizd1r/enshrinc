import { StrictMode } from 'react'
import { createRoot, hydrateRoot } from 'react-dom/client'
import './index.css'
import App from './App'

const root = document.getElementById('root')!
const app = <StrictMode><App /></StrictMode>
// Pages are prerendered at build time; hydrate when markup is already there.
if (root.firstElementChild) hydrateRoot(root, app)
else createRoot(root).render(app)
