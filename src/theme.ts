/* AItogether 主题管理：8 款主题，默认 c-light（清爽浅色）。
   主题切换同时作用于三层：
   1) 工作台 token（themes.css，按 data-ait-theme 匹配）；
   2) 上游外壳的基础 CSS 变量（--rail-bg/--list-bg/--stage-bg 等，定义在 :root）；
   3) 上游桌面外壳的「液态玻璃」层变量（--glass-surface/--lg-item-bg 等，
      定义在 .desktop-shell.wx-desktop 元素自身上）及其背景渐变与光斑层。
   2、3 通过一个 !important 的托管 <style> 注入：玻璃层变量必须声明在
   与上游相同（或更高）的元素层级上，:root 上的声明会被元素自身声明压过，
   这是 v2 换肤未生效的根源。 */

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
  /* :root 基础变量（上游 styles.css 的变量名） */
  vars: Record<string, string>;
  /* .desktop-shell.wx-desktop 元素上的玻璃层变量 */
  glass: Record<string, string>;
  /* 桌面外壳本体背景（上游写死为渐变，按主题覆盖） */
  shellBg: string;
  /* 背后流动光斑：hide = 隐藏，数字 = opacity */
  blobs: "hide" | number;
}

/* 外壳变量映射：值与 themes.css 中对应主题的 token 保持同一套配色。 */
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
    glass: {
      "--glass-surface": "rgba(255,255,255,0.75)", "--glass-border": "rgba(31,35,33,0.07)",
      "--glass-inner-border": "rgba(31,35,33,0.07)", "--glass-shadow": "0 8px 32px rgba(31,35,33,0.08)",
      "--lg-item-bg": "rgba(31,35,33,0.04)", "--lg-item-hover": "rgba(31,35,33,0.07)",
      "--lg-lens-bg": "rgba(255,255,255,0.85)", "--lg-lens-border": "rgba(255,255,255,0.90)",
      "--lg-lens-shadow": "0 4px 14px rgba(31,35,33,0.10)",
    },
    shellBg: "#f7f6f3",
    blobs: "hide",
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
    glass: {
      "--glass-surface": "rgba(255,255,255,0.55)", "--glass-border": "rgba(255,255,255,0.70)",
      "--glass-inner-border": "rgba(15,23,42,0.08)", "--glass-shadow": "0 8px 32px rgba(31,38,90,0.12)",
      "--lg-item-bg": "rgba(15,23,42,0.04)", "--lg-item-hover": "rgba(15,23,42,0.075)",
      "--lg-lens-bg": "rgba(255,255,255,0.78)", "--lg-lens-border": "rgba(255,255,255,0.92)",
      "--lg-lens-shadow": "0 4px 14px rgba(31,38,90,0.12)",
    },
    shellBg: "linear-gradient(135deg, #eaefff 0%, #f4efff 48%, #ebf5ff 100%)",
    blobs: 0.22,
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
    glass: {
      "--glass-surface": "rgba(255,255,255,0.10)", "--glass-border": "rgba(255,255,255,0.20)",
      "--glass-inner-border": "rgba(255,255,255,0.14)", "--glass-shadow": "0 8px 32px rgba(0,0,0,0.25)",
      "--lg-item-bg": "rgba(255,255,255,0.08)", "--lg-item-hover": "rgba(255,255,255,0.14)",
      "--lg-lens-bg": "rgba(255,255,255,0.18)", "--lg-lens-border": "rgba(255,255,255,0.30)",
      "--lg-lens-shadow": "0 6px 20px rgba(0,0,0,0.30)",
    },
    shellBg: "linear-gradient(135deg, #1e3a8a 0%, #7e22ce 55%, #db2777 100%)",
    blobs: 0.3,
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
    glass: {
      "--glass-surface": "rgba(245,242,234,0.05)", "--glass-border": "rgba(201,164,92,0.22)",
      "--glass-inner-border": "rgba(255,255,255,0.07)", "--glass-shadow": "0 10px 40px rgba(0,0,0,0.50)",
      "--lg-item-bg": "rgba(255,255,255,0.04)", "--lg-item-hover": "rgba(201,164,92,0.10)",
      "--lg-lens-bg": "rgba(245,242,234,0.10)", "--lg-lens-border": "rgba(201,164,92,0.35)",
      "--lg-lens-shadow": "0 6px 20px rgba(0,0,0,0.40)",
    },
    shellBg: "#0c0c0e",
    blobs: "hide",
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
    glass: {
      "--glass-surface": "rgba(255,255,255,0.05)", "--glass-border": "rgba(143,163,191,0.18)",
      "--glass-inner-border": "rgba(255,255,255,0.07)", "--glass-shadow": "0 10px 40px rgba(0,0,0,0.45)",
      "--lg-item-bg": "rgba(255,255,255,0.04)", "--lg-item-hover": "rgba(56,189,248,0.10)",
      "--lg-lens-bg": "rgba(232,238,247,0.10)", "--lg-lens-border": "rgba(143,163,191,0.30)",
      "--lg-lens-shadow": "0 6px 20px rgba(0,0,0,0.35)",
    },
    shellBg: "#0a1628",
    blobs: 0.12,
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
    glass: {
      "--glass-surface": "rgba(255,251,243,0.78)", "--glass-border": "rgba(62,47,35,0.10)",
      "--glass-inner-border": "rgba(62,47,35,0.07)", "--glass-shadow": "0 8px 28px rgba(62,47,35,0.10)",
      "--lg-item-bg": "rgba(62,47,35,0.04)", "--lg-item-hover": "rgba(62,47,35,0.07)",
      "--lg-lens-bg": "rgba(255,251,243,0.90)", "--lg-lens-border": "rgba(255,255,255,0.90)",
      "--lg-lens-shadow": "0 4px 14px rgba(62,47,35,0.12)",
    },
    shellBg: "#f5efe6",
    blobs: "hide",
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
    glass: {
      "--glass-surface": "rgba(139,92,246,0.07)", "--glass-border": "rgba(139,92,246,0.28)",
      "--glass-inner-border": "rgba(139,92,246,0.16)", "--glass-shadow": "0 0 24px rgba(139,92,246,0.35)",
      "--lg-item-bg": "rgba(139,92,246,0.08)", "--lg-item-hover": "rgba(139,92,246,0.16)",
      "--lg-lens-bg": "rgba(139,92,246,0.16)", "--lg-lens-border": "rgba(139,92,246,0.40)",
      "--lg-lens-shadow": "0 0 18px rgba(139,92,246,0.45)",
    },
    shellBg: "#070714",
    blobs: 0.35,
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
    glass: {
      "--glass-surface": "rgba(255,255,255,0.70)", "--glass-border": "rgba(34,48,60,0.08)",
      "--glass-inner-border": "rgba(34,48,60,0.06)", "--glass-shadow": "0 8px 28px rgba(34,48,60,0.07)",
      "--lg-item-bg": "rgba(34,48,60,0.035)", "--lg-item-hover": "rgba(34,48,60,0.06)",
      "--lg-lens-bg": "rgba(255,255,255,0.85)", "--lg-lens-border": "rgba(255,255,255,0.92)",
      "--lg-lens-shadow": "0 4px 14px rgba(34,48,60,0.10)",
    },
    shellBg: "#eef1f4",
    blobs: "hide",
  },
};

const SHELL_STYLE_ID = "ait-shell-theme";

function varsBlock(selector: string, vars: Record<string, string>): string {
  const lines = Object.entries(vars)
    .map(([k, v]) => `  ${k}: ${v} !important;`)
    .join("\n");
  return `${selector} {\n${lines}\n}\n`;
}

function renderShellCss(theme: ShellTheme): string {
  const parts: string[] = [];
  parts.push(`:root {\n  color-scheme: ${theme.scheme};\n}`);
  parts.push(varsBlock(":root", theme.vars));
  /* 玻璃层变量定义在外壳元素自身上，必须在同一层级声明才能覆盖。 */
  parts.push(varsBlock(":root .desktop-shell.wx-desktop", theme.glass));
  parts.push(
    `:root .desktop-shell.wx-desktop {\n  background: ${theme.shellBg} !important;\n}\n`,
  );
  if (theme.blobs === "hide") {
    parts.push(`.lg-blobs {\n  display: none !important;\n}\n`);
  } else {
    parts.push(`.lg-blob {\n  opacity: ${theme.blobs} !important;\n}\n`);
  }
  return parts.join("\n");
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
