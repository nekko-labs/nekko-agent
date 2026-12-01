const assert = require('assert');
const { mean, median, range } = require('./src/stats');

assert.strictEqual(mean([1, 2, 3, 4]), 2.5);
assert.strictEqual(median([3, 1, 2]), 2);
assert.strictEqual(median([4, 1, 3, 2]), 2.5);
assert.strictEqual(median([10, 2, 38, 23, 38, 23, 21]), 23);
assert.strictEqual(range([5, 1, 9]), 8);
assert.ok(Number.isNaN(median([])));
console.log('all tests passed');
