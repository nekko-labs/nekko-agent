// electron-builder afterAllArtifactBuild hook: publish the setup .exe with the release (setup-card.cjs).
exports.default = () => require('./setup-card.cjs').extraArtifacts();
