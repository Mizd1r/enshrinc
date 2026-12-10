import { useEffect, useState } from "react";
export type Route = "/" | "/terminal" | "/keys" | "/history" | "/tier" | "/security";
const ROUTES: Route[] = ["/", "/terminal", "/keys", "/history", "/tier", "/security"];
const cur = (): Route => (ROUTES.includes(location.pathname as Route) ? (location.pathname as Route) : "/");
const subs = new Set<() => void>();
export function go(r: Route, search = "") {
  if (location.pathname + location.search !== r + search) history.pushState(null, "", r + search);
  subs.forEach((f) => f());
  window.scrollTo({ top: 0 });
}
export function useRoute() {
  const [r, setR] = useState(cur);
  useEffect(() => {
    const f = () => setR(cur());
    subs.add(f); window.addEventListener("popstate", f);
    return () => { subs.delete(f); window.removeEventListener("popstate", f); };
  }, []);
  return r;
}
