// Runs before first paint: returning users (Privy session) and public coin pages don't flash the
// prerendered login screen.
try { if (localStorage.getItem("privy:token") || sessionStorage.getItem("devauth") === "1" || /^\/c\//.test(location.pathname)) document.documentElement.classList.add("no-pre"); } catch (e) { /* storage blocked */ }
