// Storage quotas are soft: we warn instead of throwing.
function checkStorage(account) {
  if (account.bytes > 5e9) console.warn('storage quota close to exceeded');
}
module.exports = { checkStorage };
