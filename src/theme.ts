/* AItogether 主题管理：8 款主题，默认 c-light（清爽浅色）。
   主题切换同时作用于两层：
   1) 工作台 token（themes.css，按 data-ait-theme 匹配）；
   2) 上游外壳的 CSS 变量（--rail-bg/--list-bg/--stage-bg 等）——通过一个
      !important 的托管 <style> 注入，避免与上游 data-theme="dark" 规则
      以及外观设置写入的 inline 变量互相覆盖。 */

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

interface ShellTheme {
  scheme: "light" | "dark";
  vars: Record<string, string>;
}

/* 外壳变量映射：键为上游 styles.css 的变量名，值与 themes.css 中
   对应主题的 token 保持同一套配色。 */
const SHELL_THEMES: Record<string, ShellTheme> = {
  "c-light": {
    scheme: "light",
    vars: {
      "--rail-bg": "#f0efea", "--rail-hover": "#e7e5df", "--rail-active": "rgba(14,159,110,0.12)",
      "--list-bg": "#ffffff", "--stage-bg": "#f7f6f3",
      "--card-hover": "#f0efea", "--card-active": "rgba(14,159,110,0.10)", "--card-active-border": "rgba(14,159,110,0.35)",
      "--border": "#e7e5df", "--border-strong": "#d8d5cc",
      "--text-main": "#1f2321", "--text-sub": "#6b7280", "--text-muted": "#9aa39d",
      "--primary": "#0e9f6e", "--primary-hover": "#0b8457", "--primary-soft": "rgba(14,159,110,0.12)",
      "--online": "#0e9f6e", "--danger": "#dc2626", "--danger-hover": "#b91c1c", "--danger-soft": "#fef2f2",
      "--warn-bg": "#fffbeb", "--warn-border": "#fde68a", "--warn-text": "#92400e",
    },
  },
  "original": {
    scheme: "light",
    vars: {
      "--rail-bg": "#f2f5fa", "--rail-hover": "#e7ecf5", "--rail-active": "#e3eeff",
      "--list-bg": "#ffffff", "--stage-bg": "#f7f9fc",
      "--card-hover": "#f5f8fc", "--card-active": "#eff6ff", "--card-active-border": "#c7dfff",
      "--border": "#e6ebf2", "--border-strong": "#d0dae7",
      "--text-main": "#111827", "--text-sub": "#64748b", "--text-muted": "#94a3b8",
      "--primary": "#0064e0", "--primary-hover": "#0054bd", "--primary-soft": "rgba(0,100,224,0.11)",
      "--online": "#10b981", "--danger": "#ef4444", "--danger-hover": "#dc2626", "--danger-soft": "#fef2f2",
      "--warn-bg": "#fffbeb", "--warn-border": "#fde68a", "--warn-text": "#92400e",
    },
  },
  "a-glass": {
    scheme: "dark",
    vars: {
      "--rail-bg": "rgba(255,255,255,0.06)", "--rail-hover": "rgba(255,255,255,0.12)", "--rail-active": "rgba(240,171,252,0.18)",
      "--list-bg": "rgba(255,255,255,0.08)", "--stage-bg": "#2a1e5c",
      "--card-hover": "rgba(255,255,255,0.10)", "--card-active": "rgba(240,171,252,0.16)", "--card-active-border": "rgba(240,171,252,0.45)",
      "--border": "rgba(255,255,255,0.20)", "--border-strong": "rgba(255,255,255,0.32)",
      "--text-main": "#ffffff", "--text-sub": "#e2e8f0", "--text-muted": "#b6c2d9",
      "--primary": "#f0abfc", "--primary-hover": "#e879f9", "--primary-soft": "rgba(240,171,252,0.22)",
      "--online": "#6ee7b7", "--danger": "#fca5a5", "--danger-hover": "#f87171", "--danger-soft": "rgba(252,165,165,0.15)",
      "--warn-bg": "rgba(252,211,77,0.14)", "--warn-border": "rgba(252,211,77,0.35)", "--warn-text": "#fcd34d",
    },
  },
  "d-ink-gold": {
    scheme: "dark",
    vars: {
      "--rail-bg": "#1e1e21", "--rail-hover": "#26262b", "--rail-active": "rgba(201,164,92,0.16)",
      "--list-bg": "#161618", "--stage-bg": "#0c0c0e",
      "--card-hover": "#1e1e21", "--card-active": "rgba(201,164,92,0.14)", "--card-active-border": "rgba(201,164,92,0.45)",
      "--border": "#2a2a2e", "--border-strong": "#3a3a40",
      "--text-main": "#f5f2ea", "--text-sub": "#9c978c", "--text-muted": "#6f6a5f",
      "--primary": "#c9a45c", "--primary-hover": "#b08d42", "--primary-soft": "rgba(201,164,92,0.16)",
      "--online": "#7fb069", "--danger": "#d1603d", "--danger-hover": "#b34a2c", "--danger-soft": "rgba(209,96,61,0.15)",
      "--warn-bg": "rgba(217,164,65,0.13)", "--warn-border": "rgba(217,164,65,0.35)", "--warn-text": "#d9a441",
    },
  },
  "e-navy": {
    scheme: "dark",
    vars: {
      "--rail-bg": "#16294a", "--rail-hover": "#1c3258", "--rail-active": "rgba(56,189,248,0.16)",
      "--list-bg": "#10203a", "--stage-bg": "#0a1628",
      "--card-hover": "#16294a", "--card-active": "rgba(56,189,248,0.14)", "--card-active-border": "rgba(56,189,248,0.40)",
      "--border": "#1f3a5f", "--border-strong": "#2c4f7d",
      "--text-main": "#e8eef7", "--text-sub": "#8fa3bf", "--text-muted": "#5f748f",
      "--primary": "#38bdf8", "--primary-hover": "#0ea5e9", "--primary-soft": "rgba(56,189,248,0.16)",
      "--online": "#34d399", "--danger": "#f87171", "--danger-hover": "#ef4444", "--danger-soft": "rgba(248,113,113,0.15)",
      "--warn-bg": "rgba(251,191,36,0.13)", "--warn-border": "rgba(251,191,36,0.35)", "--warn-text": "#fbbf24",
    },
  },
  "f-paper": {
    scheme: "light",
    vars: {
      "--rail-bg": "#efe6d8", "--rail-hover": "#e7dac4", "--rail-active": "rgba(192,86,33,0.12)",
      "--list-bg": "#fffbf3", "--stage-bg": "#f5efe6",
      "--card-hover": "#efe6d8", "--card-active": "rgba(192,86,33,0.10)", "--card-active-border": "rgba(192,86,33,0.35)",
      "--border": "#e3d7c3", "--border-strong": "#cdbb9c",
      "--text-main": "#3e2f23", "--text-sub": "#8a7460", "--text-muted": "#ab9781",
      "--primary": "#c05621", "--primary-hover": "#9c4419", "--primary-soft": "rgba(192,86,33,0.12)",
      "--online": "#5b7553", "--danger": "#b3402a", "--danger-hover": "#93331f", "--danger-soft": "rgba(179,64,42,0.08)",
      "--warn-bg": "#faf0dc", "--warn-border": "#e3c98a", "--warn-text": "#8a5a13",
    },
  },
  "g-neon": {
    scheme: "dark",
    vars: {
      "--rail-bg": "#171733", "--rail-hover": "#1f1f42", "--rail-active": "rgba(139,92,246,0.20)",
      "--list-bg": "#101024", "--stage-bg": "#070714",
      "--card-hover": "#171733", "--card-active": "rgba(139,92,246,0.18)", "--card-active-border": "rgba(139,92,246,0.50)",
      "--border": "#2e2a5e", "--border-strong": "#453f85",
      "--text-main": "#edebff", "--text-sub": "#9d97c9", "--text-muted": "#6d67a3",
      "--primary": "#8b5cf6", "--primary-hover": "#7c3aed", "--primary-soft": "rgba(139,92,246,0.20)",
      "--online": "#22d3ee", "--danger": "#fb7185", "--danger-hover": "#f43f5e", "--danger-soft": "rgba(251,113,133,0.14)",
      "--warn-bg": "rgba(250,204,21,0.12)", "--warn-border": "rgba(250,204,21,0.35)", "--warn-text": "#facc15",
    },
  },
  "h-fog": {
    scheme: "light",
    vars: {
      "--rail-bg": "#e4eaf0", "--rail-hover": "#d9e1e8", "--rail-active": "rgba(91,132,174,0.14)",
      "--list-bg": "#ffffff", "--stage-bg": "#eef1f4",
      "--card-hover": "#e4eaf0", "--card-active": "rgba(91,132,174,0.12)", "--card-active-border": "rgba(91,132,174,0.38)",
      "--border": "#d9e1e8", "--border-strong": "#bcc9d4",
      "--text-main": "#22303c", "--text-sub": "#7a8a99", "--text-muted": "#a3b1bd",
      "--primary": "#5b84ae", "--primary-hover": "#4a6f94", "--primary-soft": "rgba(91,132,174,0.13)",
      "--online": "#4c9a7d", "--danger": "#c0453e", "--danger-hover": "#a03530", "--danger-soft": "rgba(192,69,62,0.08)",
      "--warn-bg": "#faf3e0", "--warn-border": "#e6cf8f", "--warn-text": "#8a5f14",
    },
  },
};

const SHELL_STYLE_ID = "ait-shell-theme";

function renderShellCss(theme: ShellTheme): string {
  const lines = Object.entries(theme.vars)
    .map(([k, v]) => `  ${k}: ${v} !important;`)
    .join("\n");
  return `:root {\n  color-scheme: ${theme.scheme};\n${lines}\n}\n`;
}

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
  const root = document.documentElement;
  root.dataset.aitTheme = valid;
  const shell = SHELL_THEMES[valid] ?? SHELL_THEMES[DEFAULT_THEME];
  let styleEl = document.getElementById(SHELL_STYLE_ID) as HTMLStyleElement | null;
  if (!styleEl) {
    styleEl = document.createElement("style");
    styleEl.id = SHELL_STYLE_ID;
    document.head.appendChild(styleEl);
  }
  styleEl.textContent = renderShellCss(shell);
  try {
    localStorage.setItem(STORAGE_KEY, valid);
  } catch {
    /* 忽略持久化失败 */
  }
}

export function initTheme(): void {
  applyTheme(getStoredTheme());
}
