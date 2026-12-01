const assert = require('assert');
const { slugify } = require('./src/slugify');

assert.strictEqual(slugify('Hello World'), 'hello-world');
assert.strictEqual(slugify('  Rock & Roll  '), 'rock-and-roll');
assert.strictEqual(slugify('Café Déjà Vu'), 'cafe-deja-vu');
assert.strictEqual(slugify('!!!'), '');
console.log('all tests passed');
