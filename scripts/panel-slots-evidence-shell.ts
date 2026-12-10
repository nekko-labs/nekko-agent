// The desktop shell's marker, set before the app's modules read it: plugin frames only load in the desktop app.
(window as any).nekkoChrome = { platform: 'linux', titleBarHeight: 0, setTitleBarOverlay: () => {}, onPageReloading: () => {}, serviceControl: async () => ({}) };
export {};
