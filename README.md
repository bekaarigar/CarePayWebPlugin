# CarePay Web Plugin API

Wrapper API a partner's website calls when a customer picks **no-cost EMI** at checkout. It takes the customer's
details, runs the CarePay setup steps, and returns an SSO URL.

## Run

```bash
npm install
cp .env.example .env          # then edit; export the vars (Node doesn't auto-load .env on `npm start`)
npm start
npm test
```

## `POST /carepay-web-plugin`

No authentication is required.

```json
{
  "name": "Veeraswamy",
  "mobile": "9849443231",
  "location": "Hyderabad",
  "email": "veera@example.com",
  "purchaseAmount": 50000,
  "emiTenure": 6,
  "returnUrl": "https://shop.example.com/order/42",
  "merchantId": "CP4345"
}
```

Required: `name`, `mobile`, `purchaseAmount`, `emiTenure`, `returnUrl`, `merchantId`. Optional: `email`, `location`.
`mobile` accepts `+91`/spaces and is normalised to 10 digits. `merchantId` is the CarePay doctor code (e.g. `CP4345`).

**200**
```json
{
  "status": 200,
  "message": "success",
  "data": {
    "applicationId": "2612010035",
    "url": "https://cc.carepay.money/payment/<doctorId>/<loanId>",
    "iciciCardlessEligible": true,
    "availableOptions": { "ICICI_cardless": true, "Credit_card_emi": true },
    "merchantId": "CP4345",
    "purchaseAmount": 50000, "emiTenure": 6, "returnUrl": "https://shop.example.com/order/42",
    "customer": { "name": "Veeraswamy", "mobile": "9849443231", "email": "veera@example.com", "location": "Hyderabad" }
  }
}
```

**Errors** — shape `{ "status": <code>, "error": { "code", "message", ... } }`

| HTTP | code | meaning |
|---|---|---|
| 400 | `VALIDATION_ERROR` / `INVALID_JSON` | bad input; `error.details[]` lists `{field, message}` |
| 422 | `MERCHANT_NOT_FOUND` | no CarePay merchant for `merchantId` (step 3) |
| 422 | `EMI_TENURE_NOT_AVAILABLE` | tenure not offered (step 4); `error.availableTenures` lists what is |
| 502 / 504 | `UPSTREAM_ERROR` | a CarePay call failed / timed out |

Every failure after validation includes the failed step, e.g. `"failedStep": 2, "stepName": "save-name"`:

| failedStep | stepName(s) |
|---|---|
| 1 | `register-user` |
| 2 | `save-name` |
| 3 | `find-merchant`, `create-loan` |
| 4 | `get-products`, `save-product` |
| 5 | `check-eligibility` |

`GET /health` → `{"status":"ok"}`.

## Flow (src/service.js)

1. `registerUsingMobileNo` → `userId` (returns the existing one for a known number; the only call that sends `x-api-key`)
2. `basicDetail` → save name
3. `getMerchantList?doctorCode=<merchantId>` → `doctorId`
4. `getAllProductDetail` → pick product with `advanceEmi = 0` and `totalEMI = emiTenure`
5. `saveLoanDetailsTest` (POST, JSON body) → `loanId`, `applicationId`
6. `updateProductDetail` → save product on loan
7. `checkEligibility` → `icici_eligible`
8. Return `applicationId`, SSO URL, eligibility, customer details

## `GET /webPlugin/getTransactionStatus?applicationId=<id>`

Returns the transaction, borrower, EMI and settlement status for an application. No authentication.
`applicationId` is read from the query string (a JSON body with `applicationId` is also accepted).

```json
{
  "status": 200,
  "data": {
    "transactionDetails": {
      "transactionStatus": "Successful", "orderAmount": 37800, "paymentMethod": "ICICI cardless EMI",
      "transactionDate": 1795948385601, "appplicationId": "2612020026", "disubrsalOrderPdfUrl": null
    },
    "borrowerDetails": { "borrowerContact": "9985568765", "borrowerName": "Prudhvi lakshmi" },
    "EMIdetails": { "tenure": 12, "EMIamount": 3150, "firstEmiDate": null },
    "SettlementDetails": { "settlementStatus": "Settled", "settlementUTR": "AXISCN1550429649", "settlementDate": 1795977000000 }
  },
  "attachment": null,
  "message": "success"
}
```

Key names (`appplicationId`, `disubrsalOrderPdfUrl`, `EMIdetails`, `SettlementDetails`) match the spec exactly, typos included.
Dates are epoch milliseconds, exactly as CarePay returns them (`addedOn`, `disburseDate`).

How values are derived (from the lender status trail; lenders checked: ICICI Cardless EMI, PayU, Razorpay — ICICI wins if several qualify; `UTR received` is looked up on the lender that completed the transaction):

| Field | Rule |
|---|---|
| `transactionStatus` | defaults to `Pending` (date `null`); `Successful` once a lender has `Loan Operation Complete` (date = its `addedOn`) |
| `paymentMethod` | lender with `Loan Operation Complete` (else with `Approved`): ICICI Cardless EMI → `ICICI cardless EMI`; PayU or Razorpay → `Credit card EMI`; otherwise `null` |
| `orderAmount` | `treatmentAmount` from allLeads |
| `tenure` / `EMIamount` | `totalEmi` of the assigned product / `treatmentAmount ÷ totalEmi` (2 decimals) |
| `settlementStatus` | transaction Pending/unknown → `null`; Successful without `UTR received` → `Pending`; with it → `Settled` |
| `settlementUTR` | `utr` from the disbursal API, only when `Settled` |
| `settlementDate` | `disburseDate` from the disbursal API (when Successful) |

Errors: `400` bad `applicationId`; `404 APPLICATION_NOT_FOUND` (step 1); `502/504 UPSTREAM_ERROR`. Failures carry `failedStep` / `stepName`:
1 `get-loan`, 2 `get-status-trail`, 3 `get-emi-details`, 4 `get-settlement-details`.
If the disbursal call fails while settlement is merely `Pending`, it is tolerated (date becomes `null`); once `Settled` it is an error.

## Configuration

See `.env.example`. `CAREPAY_BASE_URL` / `CAREPAY_SSO_BASE_URL` can point at a test environment.

## Notes / assumptions

- The tenure/product lookup runs **before** the loan is created, so an unsupported tenure never leaves an orphan loan.
- `returnUrl`, `location` and `email` are validated and echoed back but not sent to CarePay (the spec's APIs don't take them).
- `doctorName` for the loan is the merchant's `clinicName` (falls back to `name`).
- Products with `status: "false"` are ignored.
- The API is unauthenticated. CORS allows any origin unless `CORS_ALLOWED_ORIGINS` is set.
- `changeBy` is `user` (override with `CAREPAY_CHANGE_BY`).
- Logs mask the mobile number.
