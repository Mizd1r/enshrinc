// Path routes of the app. /terminal is kept as an alias of /trade (old links, bookmarks).
import { useEffect, useState } from "react";
export type Route = "/" | "/trade" | "/keys" | "/history" | "/tier" | "/security" | "/launch" | "/lend" | "/stealth";
const ROUTES: Route[] = ["/", "/trade", "/keys", "/history", "/tier", "/security", "/launch", "/lend", "/stealth"];
/** Public coin page of Enshrinc Launch: /c/<mint> (no login). */
export const coinMint = () => /^\/c\/([1-9A-HJ-NP-Za-km-z]{32,44})\/?$/.exec(location.pathname)?.[1] ?? null;
/** Public Quantum Exposure Scanner: /scan or /scan/<address> (no login). null = not a scanner URL; "" = no address. */
export const scanPath = () => { const m = /^\/scan(?:\/([1-9A-HJ-NP-Za-km-z]{32,44}))?\/?$/.exec(location.pathname); return m ? m[1] ?? "" : null; };
/** "Open app" on the landing page links to /login (or ?login=1): the Privy window opens at once. */
export const wantsLogin = () => location.pathname.replace(/\/$/, "") === "/login" || new URLSearchParams(location.search).has("login");
const cur = (): Route => {
  const p = location.pathname.replace(/(.)\/$/, "$1");
  if (p === "/terminal") return "/trade";
  return ROUTES.includes(p as Route) ? (p as Route) : "/";
};
const subs = new Set<() => void>();
export function go(r: Route, search = "") {
  if (location.pathname + location.search !== r + search) history.pushState(null, "", r + search);
  subs.forEach((f) => f());
  window.scrollTo({ top: 0 });
}
/** Swap the address bar without a history entry (e.g. /login → / after logging in). */
export function replace(path: string) { history.replaceState(null, "", path); subs.forEach((f) => f()); }
export function useRoute() {
  const [r, setR] = useState(cur);
  useEffect(() => {
    const f = () => setR(cur());
    subs.add(f); window.addEventListener("popstate", f);
    return () => { subs.delete(f); window.removeEventListener("popstate", f); };
  }, []);
  return r;
}
export const DOCS_URL = "https://enshrinc.com/docs";
export const GITHUB_URL = "https://github.com/Mizd1r/enshrinc";
export const verifyUrl = (programId: string) => `https://verify.osec.io/status/${programId}`;
