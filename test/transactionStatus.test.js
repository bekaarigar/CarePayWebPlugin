import { test, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { createApp } from '../src/app.js';
import { loadConfig } from '../src/config.js';
import { httpRequest } from '../src/http.js';

let calls;
let fake;
const ok = (data) => ({ status: 200, data, attachment: null, message: 'success' });

const lead = {
  userId: 'U1', loanId: 'LOAN1', firstName: 'Prudhvi lakshmi', mobileNumber: 9985568765,
  applicationId: '2612020026', treatmentAmount: '37800', doctorId: 'D1',
};
const st = (externalStatus, addedOn) => ({ externalStatus, addedOn });

function defaultFake() {
  return {
    leads: [lead],
    trail: [
      { lenderName: 'HDFC Cardless EMI 2', statuses: [st('Loan Operation Complete', 111)] }, // must be ignored
      { lenderName: 'ICICI Cardless EMI', statuses: [st('Approved', 100), st('Ready For Disbursal', 200), st('Loan Operation Complete', 300)] },
    ],
    product: { totalEmi: 12 },
    disbursal: { utr: 'AXISCN1550429649', disburseDate: 1795977000000 },
    failPath: null,
  };
}

const carepay = http.createServer((req, res) => {
  const url = new URL(req.url, 'http://x');
  calls.push({ method: req.method, path: url.pathname, query: Object.fromEntries(url.searchParams) });
  const send = (obj, code = 200) => {
    res.writeHead(code, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(obj));
  };
  if (fake.failPath === url.pathname) return send({ status: 500, message: 'boom' }, 500);
  switch (url.pathname) {
    case '/userDetails/allLeads': return send(fake.leads); // bare array, like the real API
    case '/status/getAlllenderStatusTrail': return send(ok(fake.trail));
    case '/userDetails/getAssignedProductByLoanId': return send(ok(fake.product));
    case '/api/do-details/disbursal-order/getUnifiedDisburseDataByLoanId': return send(ok(fake.disbursal));
    default: return send({ status: 404, message: 'nope' }, 404);
  }
});

let api;
let base;
before(async () => {
  await new Promise((r) => carepay.listen(0, '127.0.0.1', r));
  const config = loadConfig({ CAREPAY_BASE_URL: `http://127.0.0.1:${carepay.address().port}`, CAREPAY_TIMEOUT_MS: '2000' });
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

const get = (qs = 'applicationId=2612020026') => fetch(`${base}/webPlugin/getTransactionStatus?${qs}`);

test('successful + settled: full response', async () => {
  fake.trail[1].statuses.push(st('UTR received', 400));
  const res = await get();
  assert.equal(res.status, 200);
  const json = await res.json();
  assert.deepEqual(json, {
    status: 200,
    data: {
      transactionDetails: {
        transactionStatus: 'Successful', orderAmount: 37800, paymentMethod: 'ICICI cardless EMI',
        transactionDate: 300, appplicationId: '2612020026', disubrsalOrderPdfUrl: null,
      },
      borrowerDetails: { borrowerContact: '9985568765', borrowerName: 'Prudhvi lakshmi' },
      EMIdetails: { tenure: 12, EMIamount: 3150, firstEmiDate: null },
      SettlementDetails: { settlementStatus: 'Settled', settlementUTR: 'AXISCN1550429649', settlementDate: 1795977000000 },
    },
    attachment: null,
    message: 'success',
  });
  const leadCall = calls.find((c) => c.path === '/userDetails/allLeads');
  assert.deepEqual(leadCall.query, { pageNumber: '1', completionStatus: 'false', applicationId: '2612020026', status: '', important: 'false' });
  assert.ok(calls.every((c) => c.method === 'GET'));
  assert.equal(calls.find((c) => c.path === '/status/getAlllenderStatusTrail').query.loanId, 'LOAN1');
});

test('successful but no UTR yet: settlement Pending, no UTR', async () => {
  const json = await (await get()).json();
  assert.equal(json.data.transactionDetails.transactionStatus, 'Successful');
  assert.deepEqual(json.data.SettlementDetails, { settlementStatus: 'Pending', settlementUTR: null, settlementDate: 1795977000000 });
});

test('settlement pending tolerates missing disbursal data', async () => {
  fake.failPath = '/api/do-details/disbursal-order/getUnifiedDisburseDataByLoanId';
  const res = await get();
  assert.equal(res.status, 200);
  assert.deepEqual((await res.json()).data.SettlementDetails, { settlementStatus: 'Pending', settlementUTR: null, settlementDate: null });
});

test('approved only: Pending, null date, null settlement, disbursal not called', async () => {
  fake.trail[1].statuses = [st('Approved', 100), st('Ready For Disbursal', 200)];
  const json = await (await get()).json();
  assert.deepEqual(json.data.transactionDetails, {
    transactionStatus: 'Pending', orderAmount: 37800, paymentMethod: 'ICICI cardless EMI',
    transactionDate: null, appplicationId: '2612020026', disubrsalOrderPdfUrl: null,
  });
  assert.deepEqual(json.data.SettlementDetails, { settlementStatus: null, settlementUTR: null, settlementDate: null });
  assert.ok(!calls.some((c) => c.path.includes('getUnifiedDisburseDataByLoanId')));
});

test('no lender approved or completed: defaults to Pending with null paymentMethod', async () => {
  fake.trail = [{ lenderName: 'ICICI Cardless EMI', statuses: [st('Loan Rejected', 1)] }];
  const json = await (await get()).json();
  assert.equal(json.data.transactionDetails.transactionStatus, 'Pending');
  assert.equal(json.data.transactionDetails.paymentMethod, null);
  assert.equal(json.data.transactionDetails.transactionDate, null);
  assert.equal(json.data.SettlementDetails.settlementStatus, null);
});

// Mirrors the real PayU sample: PayU completed + UTR received, ICICI/HDFC rejected.
test('PayU completed -> Credit card EMI, settled via PayU UTR status', async () => {
  fake.trail = [
    { lenderName: 'PayU', statuses: [st('UTR received', 1796056500394), st('Loan disbursed', 1796056500330), st('Loan Operation Complete', 1795948385586), st('Approved', 1795948385192)] },
    { lenderName: 'HDFC Cardless EMI 2', statuses: [st('Loan Rejected', 1795947898380)] },
    { lenderName: 'ICICI Cardless EMI', statuses: [st('Loan Rejected', 1795947898264)] },
  ];
  const json = await (await get()).json();
  assert.deepEqual(json.data.transactionDetails, {
    transactionStatus: 'Successful', orderAmount: 37800, paymentMethod: 'Credit card EMI',
    transactionDate: 1795948385586, appplicationId: '2612020026', disubrsalOrderPdfUrl: null,
  });
  assert.deepEqual(json.data.SettlementDetails, { settlementStatus: 'Settled', settlementUTR: 'AXISCN1550429649', settlementDate: 1795977000000 });
});

test('Razorpay completed -> Credit card EMI, settlement Pending without UTR', async () => {
  fake.trail = [{ lenderName: 'Razorpay', statuses: [st('Loan Operation Complete', 500), st('Approved', 400)] }];
  const json = await (await get()).json();
  assert.equal(json.data.transactionDetails.paymentMethod, 'Credit card EMI');
  assert.equal(json.data.transactionDetails.transactionStatus, 'Successful');
  assert.equal(json.data.SettlementDetails.settlementStatus, 'Pending');
});

test('PayU approved but not completed -> Pending, Credit card EMI', async () => {
  fake.trail = [{ lenderName: 'PayU', statuses: [st('Approved', 400)] }];
  const json = await (await get()).json();
  assert.equal(json.data.transactionDetails.transactionStatus, 'Pending');
  assert.equal(json.data.transactionDetails.paymentMethod, 'Credit card EMI');
});

test('UTR received on a different lender does not settle the completing lender', async () => {
  fake.trail = [
    { lenderName: 'ICICI Cardless EMI', statuses: [st('Loan Operation Complete', 300)] },
    { lenderName: 'PayU', statuses: [st('UTR received', 400)] },
  ];
  const json = await (await get()).json();
  assert.equal(json.data.SettlementDetails.settlementStatus, 'Pending');
});

test('EMI amount is rounded to 2 decimals; missing product -> nulls', async () => {
  fake.product = { totalEmi: 3 };
  fake.leads = [{ ...lead, treatmentAmount: '10000' }];
  assert.equal((await (await get()).json()).data.EMIdetails.EMIamount, 3333.33);
  fake.product = null;
  const e = (await (await get()).json()).data.EMIdetails;
  assert.deepEqual(e, { tenure: null, EMIamount: null, firstEmiDate: null });
});

test('unknown application -> 404', async () => {
  fake.leads = [];
  const res = await get();
  assert.equal(res.status, 404);
  const json = await res.json();
  assert.equal(json.error.code, 'APPLICATION_NOT_FOUND');
  assert.equal(json.error.failedStep, 1);
});

test('only an exact applicationId match is used', async () => {
  fake.leads = [{ ...lead, applicationId: '2612020099' }];
  assert.equal((await get()).status, 404);
});

test('validation: missing / bad applicationId -> 400, nothing upstream', async () => {
  assert.equal((await get('')).status, 400);
  assert.equal((await get('applicationId=a%20b')).status, 400);
  assert.equal(calls.length, 0);
});

test('applicationId in a JSON body is accepted too', async () => {
  // fetch refuses GET bodies, so use the raw http helper
  const res = await httpRequest({ url: `${base}/webPlugin/getTransactionStatus`, method: 'GET', body: { applicationId: '2612020026' } });
  assert.equal(res.status, 200);
  assert.equal(JSON.parse(res.text).data.transactionDetails.appplicationId, '2612020026');
});

const failCases = [
  ['/userDetails/allLeads', 1, 'get-loan'],
  ['/status/getAlllenderStatusTrail', 2, 'get-status-trail'],
  ['/userDetails/getAssignedProductByLoanId', 3, 'get-emi-details'],
];
for (const [path, failedStep, stepName] of failCases) {
  test(`CarePay failure at ${path} -> failedStep ${failedStep}`, async () => {
    fake.failPath = path;
    const res = await get();
    assert.equal(res.status, 502);
    const json = await res.json();
    assert.equal(json.error.failedStep, failedStep);
    assert.equal(json.error.stepName, stepName);
  });
}

test('disbursal failure once settled -> failedStep 4', async () => {
  fake.trail[1].statuses.push(st('UTR received', 400));
  fake.failPath = '/api/do-details/disbursal-order/getUnifiedDisburseDataByLoanId';
  const res = await get();
  assert.equal(res.status, 502);
  const json = await res.json();
  assert.equal(json.error.failedStep, 4);
  assert.equal(json.error.stepName, 'get-settlement-details');
});
