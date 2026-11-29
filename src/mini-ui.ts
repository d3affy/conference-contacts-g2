export const escapeHtml = (value: string | undefined | null) => String(value ?? '').replace(/[&<>"']/g, char =>
  ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'})[char]!);

export function safeHref(value:string) {
  try {
    const url = new URL(value);
    return url.protocol === 'https:' && !url.username && !url.password ? url.href : '';
  } catch { return ''; }
}

const relativeUpdateTime = new Intl.RelativeTimeFormat('en');
const absoluteUpdateDate = new Intl.DateTimeFormat('en', { dateStyle: 'medium' });

export function profileUpdateLabel(value: string, now = Date.now()) {
  const date = new Date(value);
  const minutes = Math.floor((now - date.getTime()) / 60_000);
  if (!Number.isFinite(minutes)) return '';
  if (minutes < 1) return 'Updated recently';
  if (minutes < 60) return 'Updated ' + relativeUpdateTime.format(-minutes, 'minute');
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return 'Updated ' + relativeUpdateTime.format(-hours, 'hour');
  const days = Math.floor(hours / 24);
  if (days < 7) return 'Updated ' + relativeUpdateTime.format(-days, 'day');
  return 'Updated ' + absoluteUpdateDate.format(date);
}

export function keyboardLayout(restingHeight:number,layoutHeight:number,
  viewport:Pick<VisualViewport,'height'|'offsetTop'|'scale'>|null,editing:boolean) {
  const unzoomed=viewport?.scale===1;
  const height=unzoomed?Math.min(layoutHeight,viewport.height):layoutHeight;
  const bottom=unzoomed?Math.max(0,layoutHeight-viewport.height-viewport.offsetTop):0;
  // Ignore small viewport changes caused by browser chrome.
  const open=editing&&(!viewport||unzoomed)&&Math.max(restingHeight,layoutHeight)-height>=96;
  return {open,height,bottom};
}

export type Theme = Record<string,string|undefined>;
type ColorScheme = 'light' | 'dark';
export type ThemeMode = 'telegram' | ColorScheme;
export type TelegramAppearance = {
  colorScheme?: ColorScheme;
  isVersionAtLeast?(version: string): boolean;
  setHeaderColor?(color: string): void;
  setBackgroundColor?(color: string): void;
  setBottomBarColor?(color: string): void;
};
const names = ['bg_color','secondary_bg_color','text_color','hint_color','link_color','button_color','button_text_color',
  'header_bg_color','section_bg_color','section_separator_color','accent_text_color','destructive_text_color'] as const;
const isColor = (value: string | undefined): value is string => /^#[0-9a-f]{6}$/i.test(value ?? '');
const tokenName = (name: string) => '--app-theme-' + name.replaceAll('_','-');
export function parseThemeMode(value: string | null): ThemeMode {
  return value==='light'||value==='dark'?value:'telegram';
}

export function themeTokens(theme?:Theme) {
  return names.flatMap(name => {
    const value = theme?.[name];
    return isColor(value) ? [[tokenName(name),value]] : [];
  });
}

export function applyTheme(root:HTMLElement,theme?:Theme,telegram?:TelegramAppearance,systemScheme:ColorScheme='light',mode:ThemeMode='telegram') {
  const followTelegram=mode==='telegram';
  const scheme=followTelegram?(telegram?.colorScheme ?? systemScheme):mode;
  root.dataset.colorScheme=scheme;
  for(const name of names)root.style.removeProperty(tokenName(name));
  if(followTelegram)for(const [name,value] of themeTokens(theme))root.style.setProperty(name,value);

  const surface = isColor(theme?.secondary_bg_color) ? 'secondary_bg_color'
    : isColor(theme?.bg_color) ? 'bg_color' : undefined;
  if(!telegram)return;
  const brandSurface=scheme==='dark'?'#1c1c1c':'#ffffff';
  const color=(followTelegram&&surface)||brandSurface;
  // Telegram added arbitrary header colors in 7.0.
  const header=telegram.isVersionAtLeast?.('7.0')===false?surface:color;
  if(header)telegram.setHeaderColor?.(header);
  telegram.setBackgroundColor?.(color);
  if(telegram.isVersionAtLeast?.('7.10')!==false) {
    telegram.setBottomBarColor?.(followTelegram&&isColor(theme?.bottom_bar_bg_color)?'bottom_bar_bg_color':color);
  }
}
