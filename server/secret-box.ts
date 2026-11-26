import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';

function key(value?: string) {
  if (!value || !/^[A-Za-z0-9_-]{43}$/.test(value)) throw Error('Encryption key unavailable.');
  const decoded = Buffer.from(value, 'base64url');
  if (decoded.length !== 32) throw Error('Invalid encryption key.');
  return decoded;
}

export function seal(value: string, context: string, material?: string) {
  const nonce = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key(material), nonce);
  cipher.setAAD(Buffer.from(context));
  const encrypted = Buffer.concat([cipher.update(value, 'utf8'), cipher.final()]);
  return [nonce, cipher.getAuthTag(), encrypted].map(part => part.toString('base64url')).join('.');
}

export function unseal(value: string, context: string, material?: string, previous?: string) {
  const parts = value.split('.');
  if (parts.length !== 3) throw Error('Invalid sealed value.');
  const [nonce, tag, encrypted] = parts.map(part => Buffer.from(part, 'base64url'));
  for (const candidate of [material, previous]) {
    if (!candidate) continue;
    try {
      const decipher = createDecipheriv('aes-256-gcm', key(candidate), nonce, { authTagLength: 16 });
      decipher.setAAD(Buffer.from(context));
      decipher.setAuthTag(tag);
      return Buffer.concat([decipher.update(encrypted), decipher.final()]).toString('utf8');
    } catch { /* Try the previous key during a configured rotation. */ }
  }
  throw Error('Cannot read sealed value.');
}
