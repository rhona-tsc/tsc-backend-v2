const INTERNAL_BOOKING_SOURCE_PATTERN =
  /^(direct|tsc|tsc direct|the supreme collective|bamboo|bmm)$/i;

export const isExternalAgencyBooking = (row = {}) => {
  const source = String(row.agent || row.source || "").trim();
  return Boolean(source) && !INTERNAL_BOOKING_SOURCE_PATTERN.test(source);
};

export const getDepositPaidToInvoiceCompany = (row = {}) => {
  if (isExternalAgencyBooking(row)) return 0;

  const paidDepositInvoice = row?.depositInvoice || {};
  const depositInvoiceIsPaid =
    String(paidDepositInvoice.status || "").toLowerCase() === "paid";
  const paidDepositInvoiceGross = Number(paidDepositInvoice.gross || 0);

  // A paid deposit invoice is the clearest record of what this company
  // actually received. Prefer it to legacy payment fields, which can become
  // stale when a deposit arrangement is changed after the original contract.
  if (
    depositInvoiceIsPaid &&
    Number.isFinite(paidDepositInvoiceGross) &&
    paidDepositInvoiceGross > 0
  ) {
    return paidDepositInvoiceGross;
  }

  const chargedAmount = Number(row?.payments?.depositChargedAmount || 0);
  return Number.isFinite(chargedAmount) ? Math.max(chargedAmount, 0) : 0;
};

// Poptop retains its net artist deposit for later settlement. This is a credit
// against the client's invoice, not a receipt of funds by the invoice company.
export const getVerifiedAgentInvoiceCredit = (row = {}) => {
  if (!/poptop/i.test(String(row.agent || row.source || ''))) return 0;
  const meta = row.importMetadata || {};
  const net = Number(meta.poptopNetDeposit);
  const balance = Number(meta.poptopBalanceToCollect);
  const gross = Number(row.grossValue);
  if (!(net > 0 && balance > 0 && gross > 0)) return 0;
  return Math.abs(Math.round((gross - net - balance) * 100)) <= 1 ? net : 0;
};
