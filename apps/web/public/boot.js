// Runs before first paint: returning users (Privy session) and public coin pages don't flash the
// prerendered login screen, and a stored dark-theme choice applies before anything is drawn
// (light is the default; see src/lib/theme.ts).
try { if (localStorage.getItem("privy:token") || sessionStorage.getItem("devauth") === "1" || /^\/c\//.test(location.pathname)) document.documentElement.classList.add("no-pre"); } catch (e) { /* storage blocked */ }
try { if (localStorage.getItem("enshrinc.theme") === "dark") { document.documentElement.classList.add("dark"); document.querySelector('meta[name="theme-color"]').setAttribute("content", "#07070b"); } } catch (e) { /* storage blocked */ }
