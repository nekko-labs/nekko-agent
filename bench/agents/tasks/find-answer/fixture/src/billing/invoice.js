const { roundCents } = require('../util/money');
function invoiceTotal(lines) {
  return roundCents(lines.reduce((s, l) => s + l.qty * l.price, 0));
}
module.exports = { invoiceTotal };
