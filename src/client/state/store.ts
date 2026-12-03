import { DEFAULT_THEME } from "../themes.js";

export interface Settings {
  securityLevel: "allow-all" | "allow-html" | "strict";
  breaks: boolean;
  emoji: boolean;
  math: boolean;
  theme: string;
  autoLocate: boolean;
  extensions: string;
}

// 空字符串 = 跟随服务端默认扩展名；只有用户显式自定义时才推送 /api/config
export const DEFAULT_EXTENSIONS_STR = "";
// 旧版本硬编码在客户端的默认列表，等价于"跟随默认"，加载时迁移为空
const LEGACY_EXTENSIONS_STR = ".md, .mdx, .html, .htm, .png, .jpg, .jpeg, .gif, .svg, .webp";

export const DEFAULT_SETTINGS: Settings = {
  securityLevel: "allow-all",
  breaks: false,
  emoji: true,
  math: true,
  theme: DEFAULT_THEME,
  autoLocate: true,
  extensions: DEFAULT_EXTENSIONS_STR,
};

const SETTINGS_KEY = "vv:settings";
const LAST_FILE_KEY = "vv:lastFile";

export function loadSettings(): Settings {
  try {
    const raw = localStorage.getItem(SETTINGS_KEY);
    if (!raw) return DEFAULT_SETTINGS;
    const obj = JSON.parse(raw);
    return {
      securityLevel: obj.securityLevel ?? DEFAULT_SETTINGS.securityLevel,
      breaks: typeof obj.breaks === "boolean" ? obj.breaks : DEFAULT_SETTINGS.breaks,
      emoji: typeof obj.emoji === "boolean" ? obj.emoji : DEFAULT_SETTINGS.emoji,
      math: typeof obj.math === "boolean" ? obj.math : DEFAULT_SETTINGS.math,
      theme: obj.theme ?? DEFAULT_SETTINGS.theme,
      autoLocate: typeof obj.autoLocate === "boolean" ? obj.autoLocate : DEFAULT_SETTINGS.autoLocate,
      extensions: typeof obj.extensions === "string" && obj.extensions !== LEGACY_EXTENSIONS_STR
        ? obj.extensions
        : DEFAULT_SETTINGS.extensions,
    };
  } catch {
    return DEFAULT_SETTINGS;
  }
}

export function saveSettings(s: Settings) {
  localStorage.setItem(SETTINGS_KEY, JSON.stringify(s));
}

export function loadLastFile(): string | null {
  try {
    return localStorage.getItem(LAST_FILE_KEY);
  } catch {
    return null;
  }
}

export function saveLastFile(absPath: string) {
  try {
    localStorage.setItem(LAST_FILE_KEY, absPath);
  } catch {}
}
