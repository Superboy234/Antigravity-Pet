import type {DesktopTypeface} from './bridge';
import type {Settings} from './core';

const fallback='"Noto Sans TC", "Microsoft JhengHei UI", sans-serif';
const desktopFonts:Record<DesktopTypeface,string>={
 system:`system-ui, ${fallback}`,
 inter:`"Inter", ${fallback}`,
 'google-sans':`"Google Sans Flex", "Google Sans", ${fallback}`,
};

export function fontPresentation(settings:Settings,typeface?:DesktopTypeface){
 const following=!settings.fontOverride&&typeface!==undefined;
 return {
  font:following?desktopFonts[typeface]:settings.font,
  mono:settings.mono,
  size:settings.fontSize,
  source:following?'Antigravity 介面字型':'本機字型與繁體中文回退',
 };
}
