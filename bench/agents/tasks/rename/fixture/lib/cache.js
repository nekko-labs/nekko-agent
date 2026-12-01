const { fetchUserData } = require('./api');

const cache = new Map();

function cachedUser(id) {
  if (!cache.has(id)) cache.set(id, fetchUserData(id));
  return cache.get(id);
}

module.exports = { cachedUser };
