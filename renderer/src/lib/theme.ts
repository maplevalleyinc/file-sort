// Light, dark, or the same as Windows. Kept on this computer; every FileSort window follows it.
export type Theme = "light" | "dark" | "system";
const KEY = "fs:theme";
const media = window.matchMedia("(prefers-color-scheme: dark)");
export function getTheme(): Theme { try { const t = localStorage.getItem(KEY); return t === "light" || t === "dark" ? t : "system"; } catch { return "system"; } }
export function applyTheme(t: Theme = getTheme()) {
  const dark = t === "dark" || (t === "system" && media.matches);
  document.documentElement.classList.toggle("dark", dark);
  document.documentElement.style.colorScheme = dark ? "dark" : "light";
  window.dm?.setTheme?.(t).catch?.(() => {});
}
export function setTheme(t: Theme) { try { localStorage.setItem(KEY, t); } catch { /* ignore */ } applyTheme(t); }
media.addEventListener("change", () => applyTheme());
window.addEventListener("storage", e => { if (e.key === KEY) applyTheme(); });   // another FileSort window changed it
