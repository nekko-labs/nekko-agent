const LIMITS = { free: 1000, pro: 100000 };
function recordApiCall(account) {
  account.calls = (account.calls || 0) + 1;
  return account.calls;
}
function assertWithinPlan(account) {
  const limit = LIMITS[account.plan] ?? 0;
  if ((account.calls || 0) > limit) {
    throw new Error('quota exceeded');
  }
}
module.exports = { recordApiCall, assertWithinPlan };
