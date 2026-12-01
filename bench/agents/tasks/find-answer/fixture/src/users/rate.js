function checkRate(hits) {
  if (hits > 50) throw new Error('rate limited');
}
module.exports = { checkRate };
