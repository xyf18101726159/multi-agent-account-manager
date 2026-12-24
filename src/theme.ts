/* AItogether 主题管理：8 款主题，默认 c-light（清爽浅色）。
   主题只切换 CSS token（见 themes.css 与 docs/DESIGN.md），不改布局。 */

export interface ThemeDef {
  id: string;
  name: string;
}

export const THEMES: ThemeDef[] = [
  { id: "c-light", name: "清爽浅色" },
  { id: "original", name: "原版" },
  { id: "a-glass", name: "玻璃质感" },
  { id: "d-ink-gold", name: "深邃墨金" },
  { id: "e-navy", name: "深海军蓝" },
  { id: "f-paper", name: "暖纸陶土" },
  { id: "g-neon", name: "霓虹赛博" },
  { id: "h-fog", name: "雾蓝极简" },
];

export const DEFAULT_THEME = "c-light";
const STORAGE_KEY = "aitogether_theme_v1";

export function getStoredTheme(): string {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (raw && THEMES.some((t) => t.id === raw)) return raw;
  } catch {
    /* localStorage 不可用时用默认主题 */
  }
  return DEFAULT_THEME;
}

export function applyTheme(id: string): void {
  const valid = THEMES.some((t) => t.id === id) ? id : DEFAULT_THEME;
  document.documentElement.dataset.theme = valid;
  try {
    localStorage.setItem(STORAGE_KEY, valid);
  } catch {
    /* 忽略持久化失败 */
  }
}

export function initTheme(): void {
  document.documentElement.dataset.theme = getStoredTheme();
}
