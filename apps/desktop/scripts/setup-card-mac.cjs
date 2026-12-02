// electron-builder afterSign hook: "Install Nekko Agent.app" and the disk image folder (setup-card.cjs).
exports.default = (context) => require('./setup-card.cjs').onMacSigned(context);
