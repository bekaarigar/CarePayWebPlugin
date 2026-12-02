import { BusinessError } from './errors.js';

/**
 * Orchestrates the CarePay web-plugin login flow:
 * create user -> save name -> create loan -> save EMI product -> check eligibility -> build SSO URL.
 */
export async function createPluginSession(customer, { client, ssoBaseUrl, log = () => {} }) {
  // Step 1: user
  const userId = await client.registerUser(customer.mobile);
  log('user registered');

  // Step 2: name
  await client.saveBasicDetails({ userId, name: customer.name, mobile: customer.mobile });
  log('name saved');

  // Step 3: merchant lookup + loan
  const merchant = await client.findMerchant(customer.merchantId);
  if (!merchant?.doctorId) {
    throw new BusinessError('MERCHANT_NOT_FOUND', 'find-merchant', `No CarePay merchant found for merchantId ${customer.merchantId}`);
  }
  const doctorId = merchant.doctorId;

  // Resolve the EMI product for the requested tenure *before* creating the loan,
  // so an unsupported tenure doesn't leave an orphan loan behind in CarePay.
  const products = await client.getMerchantProducts(doctorId);
  const isActive = (p) => String(p.status).toLowerCase() !== 'false';
  const noAdvance = products.filter((p) => Number(p.advanceEmi) === 0 && isActive(p));
  const product = noAdvance.find((p) => Number(p.totalEMI) === customer.emiTenure);
  if (!product) {
    throw new BusinessError(
      'EMI_TENURE_NOT_AVAILABLE',
      'get-products',
      `EMI tenure of ${customer.emiTenure} months is not available for this merchant`,
      { availableTenures: [...new Set(noAdvance.map((p) => Number(p.totalEMI)))].sort((a, b) => a - b) },
    );
  }
  const loan = await client.createLoan({
    userId,
    name: customer.name,
    mobile: customer.mobile,
    doctorId,
    doctorName: merchant.clinicName || merchant.name,
    amount: customer.purchaseAmount,
  });
  if (!loan?.loanId) throw new BusinessError('LOAN_NOT_CREATED', 'create-loan', 'CarePay did not return a loanId');
  log('loan created');

  // Save the EMI product against the loan
  await client.saveProduct({ loanId: loan.loanId, productId: product.productId });
  log('emi product saved');

  // Step 4: eligibility
  const elig = await client.checkEligibility(loan.loanId);
  const iciciEligible = elig?.icici_eligible === true;
  log(`eligibility checked: icici=${iciciEligible}`);

  // Step 5: response
  return {
    applicationId: loan.applicationId,
    url: `${ssoBaseUrl}/payment/${encodeURIComponent(doctorId)}/${encodeURIComponent(loan.loanId)}`,
    iciciCardlessEligible: iciciEligible,
    availableOptions: {
      ICICI_cardless: iciciEligible,
      Credit_card_emi: true,
    },
    merchantId: customer.merchantId,
    purchaseAmount: customer.purchaseAmount,
    emiTenure: customer.emiTenure,
    returnUrl: customer.returnUrl,
    customer: {
      name: customer.name,
      mobile: customer.mobile,
      email: customer.email || null,
      location: customer.location || null,
    },
  };
}
