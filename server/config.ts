export type BeforehiConfig = {
  botToken?: string;
  botUsername?: string;
  webhookSecret?: string;
  pairingSecret?: string;
  origin?: string;
  googleClientId?: string;
  googleClientSecret?: string;
  googleRedirectUri?: string;
  githubClientId?: string;
  githubClientSecret?: string;
  githubRedirectUri?: string;
  githubAppSlug?:string;
  githubAppClientId?:string;
  githubAppClientSecret?:string;
  githubAppRedirectUri?:string;
  githubAppWebhookSecret?:string;
  encryptionKey?: string;
  previousEncryptionKey?: string;
  fetcher?: typeof fetch;
};

export function beforehiConfig(env = process.env): BeforehiConfig {
  return {
    botToken: env.TELEGRAM_BOT_TOKEN,
    botUsername: env.TELEGRAM_BOT_USERNAME ?? env.VITE_TELEGRAM_BOT_USERNAME,
    webhookSecret: env.TELEGRAM_WEBHOOK_SECRET,
    pairingSecret: env.PAIRING_SECRET,
    origin: env.BEFOREHI_ORIGIN,
    googleClientId: env.GOOGLE_CLIENT_ID,
    googleClientSecret: env.GOOGLE_CLIENT_SECRET,
    googleRedirectUri: env.GOOGLE_REDIRECT_URI,
    githubClientId: env.GITHUB_CLIENT_ID,
    githubClientSecret: env.GITHUB_CLIENT_SECRET,
    githubRedirectUri: env.GITHUB_REDIRECT_URI,
    githubAppSlug:env.GITHUB_APP_SLUG,
    githubAppClientId:env.GITHUB_APP_CLIENT_ID,
    githubAppClientSecret:env.GITHUB_APP_CLIENT_SECRET,
    githubAppRedirectUri:env.GITHUB_APP_REDIRECT_URI,
    githubAppWebhookSecret:env.GITHUB_APP_WEBHOOK_SECRET,
    encryptionKey: env.DATA_ENCRYPTION_KEY,
    previousEncryptionKey: env.DATA_ENCRYPTION_KEY_PREVIOUS,
  };
}
