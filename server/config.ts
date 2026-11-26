export type BeforehiConfig = {
  botToken?: string;
  webhookSecret?: string;
  pairingSecret?: string;
  origin?: string;
  googleClientId?: string;
  googleClientSecret?: string;
  googleRedirectUri?: string;
  encryptionKey?: string;
  previousEncryptionKey?: string;
  fetcher?: typeof fetch;
};

export function beforehiConfig(env = process.env): BeforehiConfig {
  return {
    botToken: env.TELEGRAM_BOT_TOKEN,
    webhookSecret: env.TELEGRAM_WEBHOOK_SECRET,
    pairingSecret: env.PAIRING_SECRET,
    origin: env.BEFOREHI_ORIGIN,
    googleClientId: env.GOOGLE_CLIENT_ID,
    googleClientSecret: env.GOOGLE_CLIENT_SECRET,
    googleRedirectUri: env.GOOGLE_REDIRECT_URI,
    encryptionKey: env.DATA_ENCRYPTION_KEY,
    previousEncryptionKey: env.DATA_ENCRYPTION_KEY_PREVIOUS,
  };
}
