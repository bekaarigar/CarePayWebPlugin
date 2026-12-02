import { test, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { createApp } from '../src/app.js';
import { loadConfig } from '../src/config.js';

// ---- Fake CarePay backend (records calls, behaviour tweakable per test) ----
let calls;
let fake; // overrides
const ok = (data) => ({ status: 200, data, attachment: null, message: 'success' });

function defaultFake() {
  return {
    merchants: [{ doctorId: 'DOC123', doctorCode: 'CP4345', clinicName: 'Life Circle', name: 'LIFE CIRCLE PVT LTD' }],
    products: [
      { productId: 'P3', advanceEmi: '0', totalEMI: '3', status: 'true' },
      { productId: 'P6ADV', advanceEmi: '1', totalEMI: '6', status: 'true' },
      { productId: 'P6', advanceEmi: '0', totalEMI: '6', status: 'true' },
    ],
    eligibility: { icici_eligible: true, hdfc_eligible: false },
    failStep: null,
  };
}

const carepay = http.createServer((req, res) => {
  const chunks = [];
  req.on('data', (c) => chunks.push(c));
  req.on('end', () => {
    const url = new URL(req.url, 'http://x');
    const body = chunks.length ? JSON.parse(Buffer.concat(chunks).toString()) : undefined;
    calls.push({ method: req.method, path: url.pathname, query: Object.fromEntries(url.searchParams), body, apiKey: req.headers['x-api-key'] });
    const send = (obj, code = 200) => {
      res.writeHead(code, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(obj));
    };
    if (fake.failStep === url.pathname) return send({ status: 500, message: 'boom' }, 500);
    switch (url.pathname) {
      case '/userDetails/registerUsingMobileNo': return send(ok('USER1'));
      case '/userDetails/basicDetail': return send(ok({ userId: 'USER1' }));
      case '/merchant/getMerchantList': return send(ok(fake.merchants));
      case '/userDetails/saveLoanDetailsTest': return send(ok({ loanId: 'LOAN1', applicationId: 'APP1', userId: 'USER1' }));
      case '/getAllProductDetail': return send(ok(fake.products));
      case '/updateProductDetail': return send(ok(''));
      case '/v1/cashfree/checkEligibility': return send(ok(fake.eligibility));
      default: return send({ status: 404, message: 'nope' }, 404);
    }
  });
});

let api;
let base;

before(async () => {
  await new Promise((r) => carepay.listen(0, '127.0.0.1', r));
  const config = loadConfig({
    CAREPAY_BASE_URL: `http://127.0.0.1:${carepay.address().port}`,
    CAREPAY_SSO_BASE_URL: 'https://cc.carepay.money',
    CAREPAY_TIMEOUT_MS: '2000',
    CORS_ALLOWED_ORIGINS: 'https://shop.example.com',
  });
  api = createApp(config).listen(0, '127.0.0.1');
  await new Promise((r) => api.once('listening', r));
  base = `http://127.0.0.1:${api.address().port}`;
});
after(() => {
  carepay.close();
  api.close();
});
beforeEach(() => {
  calls = [];
  fake = defaultFake();
});

const validBody = () => ({
  name: 'Veeraswamy',
  mobile: '+91 98494 43231',
  location: 'Hyderabad',
  email: 'veera@example.com',
  purchaseAmount: 50000,
  emiTenure: 6,
  returnUrl: 'https://shop.example.com/order/42',
  merchantId: 'CP4345',
});

const post = (body, headers = {}) =>
  fetch(`${base}/carepay-web-plugin`, { method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(body) });

test('happy path runs every step in order and returns the SSO URL', async () => {
  const res = await post(validBody());
  assert.equal(res.status, 200);
  const json = await res.json();
  assert.equal(json.data.applicationId, 'APP1');
  assert.equal(json.data.url, 'https://cc.carepay.money/payment/DOC123/LOAN1');
  assert.equal(json.data.iciciCardlessEligible, true);
  assert.deepEqual(json.data.availableOptions, { ICICI_cardless: true, Credit_card_emi: true });
  assert.ok(!('loanId' in json.data) && !('userId' in json.data), 'loanId/userId must not be exposed');
  assert.deepEqual(json.data.customer, { name: 'Veeraswamy', mobile: '9849443231', email: 'veera@example.com', location: 'Hyderabad' });

  assert.deepEqual(calls.map((c) => c.path), [
    '/userDetails/registerUsingMobileNo',
    '/userDetails/basicDetail',
    '/merchant/getMerchantList',
    '/getAllProductDetail',
    '/userDetails/saveLoanDetailsTest',
    '/updateProductDetail',
    '/v1/cashfree/checkEligibility',
  ]);
  const by = (p) => calls.find((c) => c.path === p);
  // every CarePay call is a GET except basicDetail and saveLoanDetailsTest (POST)
  const posts = ['/userDetails/basicDetail', '/userDetails/saveLoanDetailsTest'];
  for (const c of calls) assert.equal(c.method, posts.includes(c.path) ? 'POST' : 'GET', c.path);
  assert.equal(by('/userDetails/registerUsingMobileNo').query.mobileNo, '9849443231');
  // x-api-key only on registerUsingMobileNo
  assert.equal(by('/userDetails/registerUsingMobileNo').apiKey, 'carepay');
  for (const c of calls.filter((c) => c.path !== '/userDetails/registerUsingMobileNo')) assert.equal(c.apiKey, undefined, c.path);
  assert.deepEqual(by('/userDetails/basicDetail').body, { userId: 'USER1', firstName: 'Veeraswamy', mobileNumber: '9849443231' });
  assert.equal(by('/merchant/getMerchantList').query.doctorCode, 'CP4345');
  const loan = by('/userDetails/saveLoanDetailsTest');
  assert.deepEqual(loan.body, {
    name: 'Veeraswamy', userId: 'USER1', doctorId: 'DOC123', doctorName: 'Life Circle',
    identifier: '9849443231', loanAmount: 50000, identifierType: 'DOCTOR_STAFF', treatmentAmount: 50000,
  });
  assert.deepEqual(by('/getAllProductDetail').query, { doctorId: 'DOC123', assign: 'true' });
  // picks the advanceEmi=0 product for 6 months, not the advance-EMI one
  assert.equal(by('/updateProductDetail').query.productId, 'P6');
  assert.equal(by('/updateProductDetail').query.loanId, 'LOAN1');
  assert.equal(by('/updateProductDetail').query.changeBy, 'user');
  assert.equal(by('/v1/cashfree/checkEligibility').query.loanId, 'LOAN1');
});

test('reports ineligible customers', async () => {
  fake.eligibility = { icici_eligible: false, overall_eligibility: false };
  const json = await (await post(validBody())).json();
  assert.equal(json.data.iciciCardlessEligible, false);
  assert.deepEqual(json.data.availableOptions, { ICICI_cardless: false, Credit_card_emi: true });
  assert.match(json.data.url, /\/payment\/DOC123\/LOAN1$/);
});

test('validation errors return 400 with field details and call nothing upstream', async () => {
  const res = await post({ ...validBody(), mobile: '123', purchaseAmount: -5, emiTenure: 'abc', returnUrl: 'javascript:alert(1)', merchantId: '' });
  assert.equal(res.status, 400);
  const json = await res.json();
  assert.deepEqual(json.error.details.map((d) => d.field).sort(), ['emiTenure', 'merchantId', 'mobile', 'purchaseAmount', 'returnUrl']);
  assert.equal(calls.length, 0);
});

test('unknown merchant -> 422 MERCHANT_NOT_FOUND, no loan created', async () => {
  fake.merchants = [];
  const res = await post(validBody());
  assert.equal(res.status, 422);
  const json = await res.json();
  assert.equal(json.error.code, 'MERCHANT_NOT_FOUND');
  assert.equal(json.error.failedStep, 3);
  assert.equal(json.error.stepName, 'find-merchant');
  assert.ok(!calls.some((c) => c.path === '/userDetails/saveLoanDetailsTest'));
});

test('unavailable tenure -> 422 listing available tenures', async () => {
  const res = await post({ ...validBody(), emiTenure: 9 });
  assert.equal(res.status, 422);
  const json = await res.json();
  assert.equal(json.error.code, 'EMI_TENURE_NOT_AVAILABLE');
  assert.equal(json.error.failedStep, 4);
  assert.deepEqual(json.error.availableTenures, [3, 6]);
  assert.ok(!calls.some((c) => c.path === '/userDetails/saveLoanDetailsTest'), 'no loan should be created');
});

const failCases = [
  ['/userDetails/registerUsingMobileNo', 1, 'register-user'],
  ['/userDetails/basicDetail', 2, 'save-name'],
  ['/merchant/getMerchantList', 3, 'find-merchant'],
  ['/userDetails/saveLoanDetailsTest', 3, 'create-loan'],
  ['/getAllProductDetail', 4, 'get-products'],
  ['/updateProductDetail', 4, 'save-product'],
  ['/v1/cashfree/checkEligibility', 5, 'check-eligibility'],
];
for (const [path, failedStep, stepName] of failCases) {
  test(`CarePay failure at ${path} -> 502 with failedStep ${failedStep} (${stepName})`, async () => {
    fake.failStep = path;
    const res = await post(validBody());
    assert.equal(res.status, 502);
    const json = await res.json();
    assert.equal(json.error.code, 'UPSTREAM_ERROR');
    assert.equal(json.error.failedStep, failedStep);
    assert.equal(json.error.stepName, stepName);
  });
}

test('invalid JSON -> 400', async () => {
  const res = await fetch(`${base}/carepay-web-plugin`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{bad' });
  assert.equal(res.status, 400);
  assert.equal((await res.json()).error.code, 'INVALID_JSON');
});

test('CORS preflight allowed only for configured origins', async () => {
  const good = await fetch(`${base}/carepay-web-plugin`, { method: 'OPTIONS', headers: { Origin: 'https://shop.example.com' } });
  assert.equal(good.status, 204);
  assert.equal(good.headers.get('access-control-allow-origin'), 'https://shop.example.com');
  const bad = await fetch(`${base}/carepay-web-plugin`, { method: 'OPTIONS', headers: { Origin: 'https://evil.example' } });
  assert.equal(bad.headers.get('access-control-allow-origin'), null);
});

test('health check', async () => {
  assert.deepEqual(await (await fetch(`${base}/health`)).json(), { status: 'ok' });
});
