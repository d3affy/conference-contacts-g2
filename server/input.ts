export const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const bearer = /^Bearer ([A-Za-z0-9_-]{43})$/;

export function problem(statusCode: number, message: string) {
  return Object.assign(new Error(message), { statusCode });
}

export function fields(value: unknown) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw problem(400, 'Invalid request.');
  return value as Record<string, unknown>;
}

export function field(value: unknown, max: number, label = 'text') {
  if (typeof value !== 'string' || !value.trim() || value.length > max) throw problem(400, 'Invalid ' + label + '.');
  return value.trim();
}

export function idField(value: unknown) {
  if (typeof value !== 'string' || !uuid.test(value)) throw problem(404, 'Not found.');
  return value;
}

export function httpsUrl(value: unknown) {
  if (typeof value !== 'string' || value.length > 1500) return;
  try {
    const url = new URL(value);
    if (url.protocol !== 'https:' || url.username || url.password || url.port || !url.hostname.includes('.')) return;
    const host = url.hostname.toLowerCase();
    if (/^(?:\d+\.)+\d+$/.test(host) || /\.(?:local|localhost|internal|lan|home)$/.test(host)) return;
    url.hash = '';
    return url.href;
  } catch { return; }
}
