const users = {
  1: { id: 1, name: 'Ada', plan: 'pro' },
  2: { id: 2, name: 'Grace', plan: 'free' },
};

// Looks a user up by id. Throws when the id is unknown.
function fetchUserData(id) {
  const user = users[id];
  if (!user) throw new Error(`unknown user ${id}`);
  return { ...user };
}

module.exports = { fetchUserData };
