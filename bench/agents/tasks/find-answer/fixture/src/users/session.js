function openSession(user) {
  if (!user.active) throw new Error('user disabled');
  return { user: user.id, started: Date.now() };
}
module.exports = { openSession };
