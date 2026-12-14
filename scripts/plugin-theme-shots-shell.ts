// The desktop shell's marker, set before the app's modules read it.
(window as any).nekkoChrome = { platform: 'linux', titleBarHeight: 0, setTitleBarOverlay: () => {}, onPageReloading: () => {}, serviceControl: async () => ({}) };
export {};
