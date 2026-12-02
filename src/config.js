const list = (v) =>
  (v || '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);

export function loadConfig(env = process.env) {
  return {
    port: Number(env.PORT) || 3000,
    // Origins allowed to call this API from a browser. Comma separated. Empty = any origin (the API is unauthenticated).
    corsAllowedOrigins: list(env.CORS_ALLOWED_ORIGINS),
    carepay: {
      baseUrl: (env.CAREPAY_BASE_URL || 'https://backend.carepay.money').replace(/\/+$/, ''),
      apiKey: env.CAREPAY_API_KEY || 'carepay',
      // Value of the `changeBy` param in updateProductDetail (audit trail on the CarePay side).
      changeBy: env.CAREPAY_CHANGE_BY || 'user',
      timeoutMs: Number(env.CAREPAY_TIMEOUT_MS) || 15000,
      ssoBaseUrl: (env.CAREPAY_SSO_BASE_URL || 'https://cc.carepay.money').replace(/\/+$/, ''),
    },
  };
}
