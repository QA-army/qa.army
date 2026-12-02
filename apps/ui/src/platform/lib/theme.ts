// Light and dark theme, shared with RunPage (ui/run-page). RunView passes it themeStorageKey
// "qa-army-platform-ui-theme", so the run summary's own toggle stores the same choice, and TopBar follows
// <html data-theme> when that toggle changes it. When the run page mounts, it sets <html data-theme>
// to the choice stored there, if there is one, as syncStoredTheme does.
export type Theme = "light" | "dark";

export const THEME_STORAGE_KEY = "qa-army-platform-ui-theme";
const THEME_COLOUR: Readonly<Record<Theme, string>> = { light: "#f2efe9", dark: "#0b0b0e" };

function stored(): Theme | null {
  try {
    const value = window.localStorage.getItem(THEME_STORAGE_KEY);
    return value === "light" || value === "dark" ? value : null;
  } catch {
    return null;
  }
}

function apply(theme: Theme): void {
  document.documentElement.dataset.theme = theme;
  document.querySelector('meta[name="theme-color"]')?.setAttribute("content", THEME_COLOUR[theme]);
}

/** Before the first render: the stored choice, else the system preference. */
export function applyInitialTheme(): void {
  const prefersDark = typeof window.matchMedia === "function" && window.matchMedia("(prefers-color-scheme: dark)").matches;
  apply(stored() ?? (prefersDark ? "dark" : "light"));
}

export function currentTheme(): Theme {
  return document.documentElement.dataset.theme === "dark" ? "dark" : "light";
}

/** When a top bar mounts: the stored choice (another tab may have changed it), else the theme showing.
 *  It is applied and returned, so the bar's label matches the page. */
export function syncStoredTheme(): Theme {
  const theme = stored() ?? currentTheme();
  apply(theme);
  return theme;
}

export function setTheme(theme: Theme): void {
  apply(theme);
  try {
    window.localStorage.setItem(THEME_STORAGE_KEY, theme);
  } catch {
    // Storage blocked: the choice lasts for this page only.
  }
}
