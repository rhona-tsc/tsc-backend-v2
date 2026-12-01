// Proposal modelling only. This does not apply coupons or authorise payouts.
export function calculateVenueReferral({ supplierCost, websitePrice, clientDiscountPercent = 0, venueCommissionPercent = 0, fixedCosts = 0, paymentFeePercent = 0, paymentFeeFixed = 0 }) {
  const values = { supplierCost, websitePrice, fixedCosts, paymentFeeFixed };
  for (const [key, value] of Object.entries(values)) if (!Number.isFinite(value) || value < 0) throw new Error(`Invalid ${key}`);
  for (const value of [clientDiscountPercent, venueCommissionPercent, paymentFeePercent]) if (!Number.isFinite(value) || value < 0 || value > 100) throw new Error('Percentages must be between zero and 100');
  const pence = value => Math.round((value + Number.EPSILON) * 100);
  const price = pence(websitePrice), supplier = pence(supplierCost);
  const saving = Math.round(price * clientDiscountPercent / 100);
  const client = price - saving;
  const venue = Math.round(client * venueCommissionPercent / 100);
  const fees = Math.round(client * paymentFeePercent / 100) + pence(paymentFeeFixed);
  const gross = client - venue - supplier;
  return { websitePrice: price / 100, supplierCost: supplier / 100, clientSaving: saving / 100, clientPays: client / 100, venueEarns: venue / 100, tscBeforeCosts: gross / 100, paymentFees: fees / 100, tscAfterEnteredCosts: (gross - fees - pence(fixedCosts)) / 100 };
}
