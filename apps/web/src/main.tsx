import { StrictMode, lazy, Suspense } from "react";
import { createRoot } from "react-dom/client";
import App, { Splash } from "./App.tsx";
import { Login, hasSession } from "./ui/Login.tsx";
import "./styles.css";

// production: Privy; `vite --mode localnet`: local test signer (dead code in production builds)
const Account = lazy(() => (import.meta.env.MODE === "localnet" ? import("./lib/devaccount.tsx") : import("./lib/privy.tsx")));

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <Suspense fallback={hasSession() ? <Splash /> : <Login onLogin={null} />}>
      <Account><App /></Account>
    </Suspense>
  </StrictMode>,
);
