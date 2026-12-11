// Static first paint: the login screen rendered at build time into index.html (scripts/prerender-login.mjs),
// so the page shows before any JS. React replaces it on start.
import { renderToString } from "react-dom/server";
import { Login } from "./screens/login.tsx";

export const render = () => renderToString(<Login onLogin={null} />);
