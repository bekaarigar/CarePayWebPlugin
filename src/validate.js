import { ValidationError } from './errors.js';

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function str(v) {
  return typeof v === 'string' ? v.trim() : v == null ? '' : String(v).trim();
}

/** Normalises an Indian mobile number to 10 digits; returns null if invalid. */
export function normalizeMobile(raw) {
  let digits = str(raw).replace(/[\s\-()]/g, '');
  digits = digits.replace(/^\+?91(?=\d{10}$)/, '').replace(/^0(?=\d{10}$)/, '');
  return /^[6-9]\d{9}$/.test(digits) ? digits : null;
}

/** Validates the applicationId for the transaction-status API. */
export function validateApplicationId(raw) {
  const id = str(raw);
  if (!id) throw new ValidationError([{ field: 'applicationId', message: 'applicationId is required' }]);
  if (!/^[A-Za-z0-9_-]{1,30}$/.test(id)) {
    throw new ValidationError([{ field: 'applicationId', message: 'applicationId may only contain letters, digits, - and _' }]);
  }
  return id;
}

/**
 * Validates and normalises the partner payload.
 * Accepted fields: name, mobile, location, email, purchaseAmount, emiTenure, returnUrl, merchantId.
 */
export function validateCustomerRequest(body) {
  const errors = [];
  const b = body && typeof body === 'object' ? body : {};
  const out = {};

  out.name = str(b.name);
  if (!out.name) errors.push({ field: 'name', message: 'name is required' });
  else if (out.name.length > 100) errors.push({ field: 'name', message: 'name must be at most 100 characters' });

  out.mobile = normalizeMobile(b.mobile);
  if (!out.mobile) errors.push({ field: 'mobile', message: 'mobile must be a valid 10-digit Indian mobile number' });

  out.email = str(b.email);
  if (out.email && !EMAIL_RE.test(out.email)) errors.push({ field: 'email', message: 'email is not a valid email address' });

  out.location = str(b.location);

  const amount = typeof b.purchaseAmount === 'string' ? Number(b.purchaseAmount.trim()) : b.purchaseAmount;
  if (typeof amount !== 'number' || !Number.isFinite(amount) || amount <= 0) {
    errors.push({ field: 'purchaseAmount', message: 'purchaseAmount must be a number greater than 0' });
  } else {
    out.purchaseAmount = amount;
  }

  const tenure = typeof b.emiTenure === 'string' ? Number(b.emiTenure.trim()) : b.emiTenure;
  if (!Number.isInteger(tenure) || tenure <= 0) {
    errors.push({ field: 'emiTenure', message: 'emiTenure must be a positive whole number of months' });
  } else {
    out.emiTenure = tenure;
  }

  out.returnUrl = str(b.returnUrl);
  if (!out.returnUrl) {
    errors.push({ field: 'returnUrl', message: 'returnUrl is required' });
  } else {
    try {
      const u = new URL(out.returnUrl);
      if (!['http:', 'https:'].includes(u.protocol)) throw new Error('bad protocol');
    } catch {
      errors.push({ field: 'returnUrl', message: 'returnUrl must be a valid http(s) URL' });
    }
  }

  out.merchantId = str(b.merchantId);
  if (!out.merchantId) errors.push({ field: 'merchantId', message: 'merchantId is required' });
  else if (!/^[A-Za-z0-9_-]{1,50}$/.test(out.merchantId)) {
    errors.push({ field: 'merchantId', message: 'merchantId may only contain letters, digits, - and _' });
  }

  if (errors.length) throw new ValidationError(errors);
  return out;
}
