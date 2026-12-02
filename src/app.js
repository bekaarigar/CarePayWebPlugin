import crypto from 'node:crypto';
import express from 'express';
import { CarePayClient } from './carepayClient.js';
import { createPluginSession } from './service.js';
import { getTransactionStatus } from './transactionStatus.js';
import { validateApplicationId, validateCustomerRequest } from './validate.js';
import { BusinessError, CarePayError, ValidationError, STEP_NUMBERS } from './errors.js';

export function createApp(config, { client } = {}) {
  const carepay = client || new CarePayClient(config.carepay);
  const app = express();
  app.disable('x-powered-by');
  app.use(express.json({ limit: '10kb' }));

  // --- CORS (only if the partner calls this straight from the browser) ---
  app.use((req, res, next) => {
    const origin = req.headers.origin;
    const allowed = config.corsAllowedOrigins;
    const anyOrigin = allowed.length === 0 || allowed.includes('*');
    if (origin && (anyOrigin || allowed.includes(origin))) {
      res.set({
        'Access-Control-Allow-Origin': anyOrigin ? '*' : origin,
        Vary: 'Origin',
        'Access-Control-Allow-Headers': 'Content-Type',
        'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
      });
    }
    if (req.method === 'OPTIONS') return res.sendStatus(204);
    next();
  });

  app.get('/health', (_req, res) => res.json({ status: 'ok' }));

  app.post('/carepay-web-plugin', async (req, res, next) => {
    try {
      const customer = validateCustomerRequest(req.body);
      const reqId = crypto.randomUUID().slice(0, 8);
      const data = await createPluginSession(customer, {
        client: carepay,
        ssoBaseUrl: config.carepay.ssoBaseUrl,
        // Mobile is masked to avoid putting customer PII in logs.
        log: (msg) => console.log(`[${reqId}] merchant=${customer.merchantId} mobile=******${customer.mobile.slice(-4)} ${msg}`),
      });
      res.json({ status: 200, message: 'success', data });
    } catch (err) {
      next(err);
    }
  });

  // GET /webPlugin/getTransactionStatus?applicationId=...  (a JSON body with applicationId is also accepted)
  app.get('/webPlugin/getTransactionStatus', async (req, res, next) => {
    try {
      const applicationId = validateApplicationId(req.query.applicationId ?? req.body?.applicationId);
      const data = await getTransactionStatus(applicationId, { client: carepay });
      res.json({ status: 200, data, attachment: null, message: 'success' });
    } catch (err) {
      next(err);
    }
  });

  app.use((_req, res) => res.status(404).json({ status: 404, error: { code: 'NOT_FOUND', message: 'Not found' } }));

  // eslint-disable-next-line no-unused-vars
  app.use((err, _req, res, _next) => {
    const send = (code, errCode, message, extra = {}) => res.status(code).json({ status: code, error: { code: errCode, message, ...extra } });

    if (err instanceof ValidationError) return send(400, 'VALIDATION_ERROR', err.message, { details: err.details });
    if (err.type === 'entity.parse.failed') return send(400, 'INVALID_JSON', 'Request body is not valid JSON');
    if (err.type === 'entity.too.large') return send(413, 'PAYLOAD_TOO_LARGE', 'Request body too large');
    const stepInfo = (e) => ({ failedStep: STEP_NUMBERS[e.step], stepName: e.step });
    if (err instanceof BusinessError) return send(err.httpStatus, err.code, err.message, { ...stepInfo(err), ...err.extra });
    if (err instanceof CarePayError) {
      console.error(`CarePay step ${STEP_NUMBERS[err.step]} "${err.step}" failed: ${err.message}`);
      return send(err.timeout ? 504 : 502, 'UPSTREAM_ERROR', err.message, stepInfo(err));
    }
    console.error(err);
    return send(500, 'INTERNAL_ERROR', 'Something went wrong');
  });

  return app;
}
