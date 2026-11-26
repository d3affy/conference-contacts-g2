export const escapeHtml = (value: string | undefined | null) => String(value ?? '').replace(/[&<>"']/g, char =>
  ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'})[char]!);

export function safeHref(value:string) {
  try {
    const url = new URL(value);
    return url.protocol === 'https:' && !url.username && !url.password ? url.href : '';
  } catch { return ''; }
}

export type Theme = Record<string,string|undefined>;
const names = ['bg_color','secondary_bg_color','text_color','hint_color','link_color','button_color','button_text_color',
  'header_bg_color','section_bg_color','section_separator_color','accent_text_color','destructive_text_color'] as const;
export function themeTokens(theme?:Theme) {
  return names.flatMap(name => {
    const value = theme?.[name];
    return value && /^#[0-9a-f]{6}$/i.test(value) ? [['--tg-theme-' + name.replaceAll('_','-'),value]] : [];
  });
}

export function applyTheme(root:HTMLElement,theme?:Theme) {
  for (const name of names) root.style.removeProperty('--tg-theme-' + name.replaceAll('_','-'));
  for (const [name,value] of themeTokens(theme)) root.style.setProperty(name,value);
}
