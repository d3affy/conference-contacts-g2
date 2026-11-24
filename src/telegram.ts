export function isTelegramRecipient(value: string): boolean {
  return /^@?[a-z][a-z0-9_]{3,30}[a-z0-9]$/i.test(value.trim());
}

export function telegramDraft(name: string, conference: string, met: boolean, opener: string): string {
  const firstName = name.trim().split(/\s+/)[0];
  const atEvent = conference ? ` at ${conference}` : '';
  if (met) return `Hi ${firstName}! It was great talking with you${atEvent}. Let's stay in touch!`;
  const introduction = conference ? `I found your profile through ${conference}.` : "I'd love to connect.";
  return [`Hi ${firstName}! ${introduction}`, opener].filter(Boolean).join(' ');
}

export function telegramLink(recipient: string, draft: string, shareUrl?: string): string {
  const handle = recipient.trim().replace(/^@/, '');
  if (recipient.trim() && !isTelegramRecipient(recipient)) throw new Error('Invalid Telegram username');
  const url = new URL(handle ? 'https://t.me/' + handle : 'https://t.me/share/url');
  if (!handle) {
    if (!shareUrl || !/^https?:\/\//i.test(shareUrl)) throw new Error('Enter a Telegram recipient');
    url.searchParams.set('url', shareUrl);
  }
  url.searchParams.set('text', draft);
  return url.href;
}
