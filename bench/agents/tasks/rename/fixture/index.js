const { fetchUserData } = require('./lib/api');
const { cachedUser } = require('./lib/cache');

const a = fetchUserData(1);
const b = cachedUser(2);
console.log(`${a.name}:${a.plan},${b.name}:${b.plan}`);
