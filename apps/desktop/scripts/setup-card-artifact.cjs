// electron-builder artifactBuildCompleted hook: the Windows setup .exe (setup-card.cjs).
exports.default = (context) => require('./setup-card.cjs').onArtifact(context);
