import { BusinessError, CarePayError } from './errors.js';

// Lenders that can complete a transaction, in priority order, and the payment method each maps to.
const LENDERS = [
  { name: 'icici cardless emi', paymentMethod: 'ICICI cardless EMI' },
  { name: 'payu', paymentMethod: 'Credit card EMI' },
  { name: 'razorpay', paymentMethod: 'Credit card EMI' },
];

const norm = (s) => String(s ?? '').trim().toLowerCase();
const findStatus = (statuses, name) => statuses.filter((s) => norm(s.externalStatus) === norm(name));
const latest = (items) => items.reduce((a, b) => (Number(b.addedOn) > Number(a.addedOn) ? b : a));
const round2 = (n) => Math.round(n * 100) / 100;

/**
 * Builds the transaction-status response for an application id.
 *
 * Steps (reported as failedStep on errors):
 *   1 get-loan, 2 get-status-trail, 3 get-emi-details, 4 get-settlement-details
 */
export async function getTransactionStatus(applicationId, { client }) {
  // 1. applicationId -> lead (loanId, borrower, treatmentAmount)
  const leads = await client.findLeadsByApplicationId(applicationId);
  const lead = leads.find((l) => String(l.applicationId) === applicationId);
  if (!lead?.loanId) {
    throw new BusinessError('APPLICATION_NOT_FOUND', 'get-loan', `No application found for applicationId ${applicationId}`, {}, 404);
  }
  const loanId = lead.loanId;
  const treatmentAmount = Number(lead.treatmentAmount);
  const orderAmount = Number.isFinite(treatmentAmount) ? treatmentAmount : null;

  // 2. Transaction status from the lender status trail (ICICI / PayU / Razorpay).
  //    Defaults to Pending; Successful once a lender has "Loan Operation Complete".
  const trail = await client.getLenderStatusTrail(loanId);
  const candidates = LENDERS.map((l) => {
    const lender = trail.find((t) => norm(t.lenderName) === l.name);
    return { ...l, statuses: Array.isArray(lender?.statuses) ? lender.statuses : [] };
  });
  const completedBy = candidates.find((c) => findStatus(c.statuses, 'Loan Operation Complete').length);
  const approvedBy = candidates.find((c) => findStatus(c.statuses, 'Approved').length);
  const active = completedBy || approvedBy || null; // the lender that decides payment method / settlement
  const statuses = active ? active.statuses : [];

  let transactionStatus = 'Pending';
  let transactionDate = null;
  const paymentMethod = active ? active.paymentMethod : null;
  if (completedBy) {
    transactionStatus = 'Successful';
    transactionDate = latest(findStatus(completedBy.statuses, 'Loan Operation Complete')).addedOn;
  }

  // 3. EMI details
  const product = await client.getAssignedProduct(loanId);
  const totalEmi = Number(product?.totalEmi);
  const tenure = totalEmi > 0 ? totalEmi : null;
  const emiAmount = tenure && orderAmount !== null ? round2(orderAmount / tenure) : null;

  // 4. Settlement details (only once the transaction is successful)
  let settlement = { settlementStatus: null, settlementUTR: null, settlementDate: null };
  if (transactionStatus === 'Successful') {
    const settled = findStatus(statuses, 'UTR received').length > 0;
    let disbursal = null;
    try {
      disbursal = await client.getDisbursalData(loanId);
    } catch (err) {
      // Disbursal data may not exist yet while settlement is pending; only fatal once settled.
      if (settled || !(err instanceof CarePayError)) throw err;
    }
    settlement = {
      settlementStatus: settled ? 'Settled' : 'Pending',
      settlementUTR: settled ? disbursal?.utr ?? null : null,
      settlementDate: disbursal?.disburseDate ?? null,
    };
  }

  // Key names (including spellings like "appplicationId") follow the API spec exactly.
  return {
    transactionDetails: {
      transactionStatus,
      orderAmount,
      paymentMethod,
      transactionDate,
      appplicationId: String(lead.applicationId),
      disubrsalOrderPdfUrl: null,
    },
    borrowerDetails: {
      borrowerContact: lead.mobileNumber == null ? null : String(lead.mobileNumber),
      borrowerName: lead.firstName ?? null,
    },
    EMIdetails: {
      tenure,
      EMIamount: emiAmount,
      firstEmiDate: null,
    },
    SettlementDetails: settlement,
  };
}
