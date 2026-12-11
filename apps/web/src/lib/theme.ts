// Light by default (the approved design); the sun/moon switch in the header stores the choice.
export const THEME_KEY = "enshrinc.theme";
export const isDark = () => document.documentElement.classList.contains("dark");
export function initTheme() {
  let t: string | null = null;
  try { t = localStorage.getItem(THEME_KEY); } catch { /* storage blocked */ }
  setTheme(t === "dark", false);
}
export function setTheme(dark: boolean, save = true) {
  document.documentElement.classList.toggle("dark", dark);
  document.querySelector('meta[name="theme-color"]')?.setAttribute("content", dark ? "#07070b" : "#f4f5f7");
  if (save) try { localStorage.setItem(THEME_KEY, dark ? "dark" : "light"); } catch { /* storage blocked */ }
}
