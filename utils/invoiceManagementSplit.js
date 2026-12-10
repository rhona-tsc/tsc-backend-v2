// Invoice management is the booking margin plus Ewan's complete allocation.
// Derive it from complete fee evidence each time, never by adding Ewan again to
// accounting.commissionGross (which may already contain the management split).
export const MANAGEMENT_SPLIT_POLICY = 'commission-plus-ewan-v1';
const pence = value => Math.round(Number(value) * 100);
const finite = value => value !== null && value !== undefined && value !== '' && Number.isFinite(Number(value));
const name = value => String(value || '').normalize('NFKD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z]/g, '');
const isEwan = row => String(row?.musicianId || '') === '6a05f1a00358e40a87adb33d' || name(row?.name || [row?.firstName, row?.lastName].filter(Boolean).join(' ')) === 'ewanmcintosh';
const fee = row => {
  const candidates = [row?.totalFee, row?.fee, row?.agreedFee];
  return candidates.find(value => finite(value) && Number(value) > 0);
};
const inactive = row => row?.withdrawnAt || ['withdrawn','cancelled','replaced','declined','unavailable'].includes(String(row?.status || '').toLowerCase());
const deduplicate = rows => {
 const found = new Map();
 for (const row of rows || []) {
  if (inactive(row)) continue;
  const key = row.roleSlotId || String(row.musicianId || row.email || row.name || '');
  if (!key || found.has(key)) continue;
  found.set(key, row);
 }
 return [...found.values()];
};
export function resolveInvoiceManagementSplit(row, {storedGross} = {}) {
 const gross = pence(storedGross);
 if (!Number.isSafeInteger(gross) || gross <= 0) return {eligible:false,reason:'booking-total-required'};
 const meta = row.importMetadata || {};
 const raw = meta.approvedAllocationPlan || meta.proposedAllocationRateReview;
 const approved = raw && raw.approved !== false && (meta.approvedAllocationPlan || raw.approved || raw.approvedAt || meta.allocationApprovedAt);
 const plan = approved ? raw : null;
 let planRows = plan?.rows || [];
 const expected = Number(row.bandSize) || row.lineupComposition?.length || planRows.length;
 const all = deduplicate(row.assignedMusicians?.length ? row.assignedMusicians : row.bookingMusicians?.length ? row.bookingMusicians : row.bookingDetails?.assignedMusicians);
 const ewanIdentity = all.find(isEwan);
 if (ewanIdentity) planRows = planRows.map(r => name(r.name) === 'ewanm' && !r.musicianId ? {...r,musicianId:ewanIdentity.musicianId} : r);
 const complete = rows => expected > 0 && rows.length === expected && rows.every(r => fee(r) !== undefined);
 // An approved budget can include a not-yet-selected deputy or held duty.
 const plannedFees = complete(planRows) ? planRows.reduce((t,r)=>t+pence(fee(r)),0) : null;
 const plannedCommission = plan?.commission ?? plan?.commissionBeforeVatAndExpenses;
 const plannedIncome = plan?.income ?? (finite(plannedCommission) && plannedFees !== null ? (Number(plannedCommission) + Number(plan.total ?? plan.musicianTotal ?? plannedFees/100) + (plan.total == null ? Number(plan.keyboardReserve||0)+Number(plan.bandLeadingFeeReserved||0) : 0)) : null);
 let reserve = 0;
 if (plannedFees !== null && finite(plannedCommission) && finite(plannedIncome)) {
  if (pence(plannedIncome) !== gross) return {eligible:false,reason:'approved-budget-total-mismatch'};
  reserve = gross - pence(plannedCommission) - plannedFees;
  if (reserve < 0) return {eligible:false,reason:'approved-budget-cost-mismatch'};
 }
 const members = complete(all) ? all : plannedFees !== null ? planRows : null;
 if (!members) return {eligible:false,reason:'complete-musician-fees-required'};
 const currency = String(row.accounting?.currency || row.currency || 'GBP').toUpperCase();
 if (members.some(member => member.currency && String(member.currency).toUpperCase() !== currency)) return {eligible:false,reason:'musician-currency-conversion-required'};
 const musicianFees = members.reduce((t,r)=>t+pence(fee(r)),0);
 const cost = musicianFees + reserve;
 const commission = gross - cost;
 const ewanFee = members.filter(isEwan).reduce((t,r)=>t+pence(fee(r)),0);
 const management = commission + ewanFee;
 if (commission < 0 || management < 0 || management > gross) return {eligible:false,reason:'fees-exceed-booking-total'};
 return {eligible:true,policy:MANAGEMENT_SPLIT_POLICY,source:members===all?'complete-allocations':'approved-allocation-budget',bookingCommissionGross:commission/100,ewanFeeGross:ewanFee/100,heldSupplierDutiesGross:reserve/100,commissionGross:management/100,passThroughGross:(gross-management)/100};
}

export function managementForPaymentStage(basis, {stage, fullGross, amountPence}) {
 if (!basis?.eligible || !['full','balance'].includes(stage)) return null;
 const full = pence(fullGross), requested = Number(amountPence);
 if (!Number.isSafeInteger(full) || !Number.isSafeInteger(requested) || requested <= 0 || requested > full || (stage === 'full' && requested !== full)) return null;
 // Deposits in this flow are allocated to management first. The unpaid
 // management element remains on a balance invoice instead of becoming zero.
 const alreadyCollected = stage === 'balance' ? full - requested : 0;
 const management = Math.min(requested, Math.max(0, pence(basis.commissionGross) - alreadyCollected));
 return {commissionPence:management,passThroughPence:requested-management};
}
