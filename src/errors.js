/** Step numbers reported to the partner when a call fails. */
export const STEP_NUMBERS = {
  'register-user': 1,
  'save-name': 2,
  'find-merchant': 3,
  'create-loan': 3,
  'get-products': 4,
  'save-product': 4,
  'check-eligibility': 5,
  // transaction-status flow
  'get-loan': 1,
  'get-status-trail': 2,
  'get-emi-details': 3,
  'get-settlement-details': 4,
};

/** Error raised for bad partner input -> HTTP 400. */
export class ValidationError extends Error {
  constructor(details) {
    super('Invalid request');
    this.name = 'ValidationError';
    this.details = details; // [{ field, message }]
  }
}

/** Error raised when something is wrong that the partner/merchant must resolve -> HTTP 422. */
export class BusinessError extends Error {
  constructor(code, step, message, extra = {}, httpStatus = 422) {
    super(message);
    this.name = 'BusinessError';
    this.code = code;
    this.step = step;
    this.httpStatus = httpStatus;
    this.extra = extra;
  }
}

/** Error raised when an underlying CarePay API call fails -> HTTP 502 (504 on timeout). */
export class CarePayError extends Error {
  constructor(step, message, { httpStatus, timeout = false } = {}) {
    super(message);
    this.name = 'CarePayError';
    this.step = step;
    this.httpStatus = httpStatus;
    this.timeout = timeout;
  }
}
