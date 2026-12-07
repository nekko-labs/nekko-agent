// Runs the Model Server Monitor straight from a source checkout: the tray's
// "Open Model Server Monitor" on a source run, with the app's own Electron as
// Node. The installed app runs the bundled CLI's `monitor` command instead.
//
//   node bin.mjs [--feed <dir>]
//
// This lives apart from main.mjs on purpose: a "am I the script being run?"
// check inside main.mjs also fires inside a bundle that rewrites
// import.meta.url to the bundle's own path (the Local Web UI's embedded CLI),
// which turned every CLI command into the monitor.

import { runMonitor } from './main.mjs';

const at = process.argv.indexOf('--feed');
runMonitor({ feed: at > 0 ? process.argv[at + 1] : undefined }).then((code) => process.exit(code));
