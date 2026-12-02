import { httpRequest } from './http.js';
import { CarePayError } from './errors.js';

/** Thin client over the CarePay backend APIs used by the web-plugin flow. */
export class CarePayClient {
  constructor({ baseUrl, apiKey, changeBy, timeoutMs }, request = httpRequest) {
    this.baseUrl = baseUrl;
    this.apiKey = apiKey;
    this.changeBy = changeBy;
    this.timeoutMs = timeoutMs;
    this.request = request;
  }

  async #call(step, { method = 'GET', path, query, body, headers }) {
    const url = new URL(this.baseUrl + path);
    for (const [k, v] of Object.entries(query || {})) url.searchParams.set(k, String(v));

    let res;
    try {
      res = await this.request({
        url: url.toString(),
        method,
        headers: headers || {},
        body,
        timeoutMs: this.timeoutMs,
      });
    } catch (err) {
      const timeout = err.code === 'ETIMEDOUT';
      throw new CarePayError(step, timeout ? 'CarePay did not respond in time' : `Could not reach CarePay (${err.code || err.message})`, { timeout });
    }

    let json;
    try {
      json = JSON.parse(res.text);
    } catch {
      throw new CarePayError(step, `CarePay returned a non-JSON response (HTTP ${res.status})`, { httpStatus: res.status });
    }
    // allLeads returns a bare JSON array rather than the usual envelope.
    if (Array.isArray(json) && res.status >= 200 && res.status < 300) return json;
    // CarePay wraps everything as { status, data, message, attachment }.
    if (res.status < 200 || res.status >= 300 || json.status !== 200) {
      throw new CarePayError(step, json.message ? `CarePay: ${json.message}` : `CarePay returned HTTP ${res.status}`, {
        httpStatus: res.status,
      });
    }
    return json.data;
  }

  /** Step 1. Creates (or fetches) the user for a mobile number; returns the userId. */
  async registerUser(mobile) {
    const userId = await this.#call('register-user', {
      method: 'GET',
      path: '/userDetails/registerUsingMobileNo',
      query: { mobileNo: mobile },
      headers: { 'x-api-key': this.apiKey }, // only this endpoint needs the key
    });
    if (!userId || typeof userId !== 'string') throw new CarePayError('register-user', 'CarePay did not return a userId');
    return userId;
  }

  /** Step 2. Saves the customer's name against the userId. */
  saveBasicDetails({ userId, name, mobile }) {
    return this.#call('save-name', {
      method: 'POST',
      path: '/userDetails/basicDetail',
      body: { userId, firstName: name, mobileNumber: mobile },
    });
  }

  /** Step 3a. Looks up the merchant by its CarePay code (e.g. CP4345). Returns null if unknown. */
  async findMerchant(merchantCode) {
    const list = await this.#call('find-merchant', {
      path: '/merchant/getMerchantList',
      query: { pageNumber: 1, noOfEntry: 10, doctorCode: merchantCode },
    });
    const merchants = Array.isArray(list) ? list : [];
    // The list endpoint may do a fuzzy match, so insist on the exact code.
    return merchants.find((m) => String(m.doctorCode).toUpperCase() === merchantCode.toUpperCase()) || null;
  }

  /** Step 3b. Creates the loan (POST with a JSON body). */
  createLoan({ userId, name, mobile, doctorId, doctorName, amount }) {
    return this.#call('create-loan', {
      method: 'POST',
      path: '/userDetails/saveLoanDetailsTest',
      body: {
        name,
        userId,
        doctorId,
        doctorName,
        identifier: mobile,
        loanAmount: amount,
        identifierType: 'DOCTOR_STAFF',
        treatmentAmount: amount,
      },
    });
  }

  /** Step 3c. All EMI products mapped to the merchant. */
  async getMerchantProducts(doctorId) {
    const products = await this.#call('get-products', {
      path: '/getAllProductDetail',
      query: { doctorId, assign: true },
    });
    return Array.isArray(products) ? products : [];
  }

  /** Step 3d. Saves the chosen EMI product against the loan. */
  saveProduct({ loanId, productId }) {
    return this.#call('save-product', {
      path: '/updateProductDetail',
      query: { loanId, changeBy: this.changeBy, productId },
    });
  }

  /** Finds leads (borrowers) by application id. Returns an array (bare array response). */
  async findLeadsByApplicationId(applicationId) {
    const leads = await this.#call('get-loan', {
      path: '/userDetails/allLeads',
      query: { pageNumber: 1, completionStatus: false, applicationId, status: '', important: false },
    });
    return Array.isArray(leads) ? leads : [];
  }

  /** Status history per lender for a loan. */
  async getLenderStatusTrail(loanId) {
    const trail = await this.#call('get-status-trail', {
      path: '/status/getAlllenderStatusTrail',
      query: { loanId },
    });
    return Array.isArray(trail) ? trail : [];
  }

  /** The EMI product assigned to a loan (may be null if none). */
  getAssignedProduct(loanId) {
    return this.#call('get-emi-details', {
      path: '/userDetails/getAssignedProductByLoanId',
      query: { loanId },
    });
  }

  /** Disbursal/settlement data (utr, disburseDate) for a loan. */
  getDisbursalData(loanId) {
    return this.#call('get-settlement-details', {
      path: '/api/do-details/disbursal-order/getUnifiedDisburseDataByLoanId',
      query: { loanId },
    });
  }

  /** Step 4. Cardless EMI eligibility. Returns the `data` object. */
  checkEligibility(loanId) {
    return this.#call('check-eligibility', {
      path: '/v1/cashfree/checkEligibility',
      query: { loanId },
    });
  }
}
