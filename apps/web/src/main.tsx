import { StrictMode, lazy, Suspense } from "react";
import { createRoot } from "react-dom/client";
import App from "./App.tsx";
import { Splash } from "./ui/frame.tsx";
import { Login, hasSession } from "./screens/login.tsx";
import { wantsLogin } from "./lib/router.ts";
import { initTheme } from "./lib/theme.ts";
import "./app.css";

initTheme();
// production: Privy; `vite --mode localnet`: local test signer (dead code in production builds)
const Account = lazy(() => (import.meta.env.MODE === "localnet" ? import("./lib/devaccount.tsx") : import("./lib/privy.tsx")));

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <Suspense fallback={hasSession() && !wantsLogin() ? <Splash /> : <Login onLogin={null} />}>
      <Account><App /></Account>
    </Suspense>
  </StrictMode>,
);
