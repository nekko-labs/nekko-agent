// The desktop shell's marker, set before the app's modules read it.
(window as any).nekkoChrome = { platform: 'linux', titleBarHeight: 0, setTitleBarOverlay: () => {}, onPageReloading: () => {}, serviceControl: async () => ({}) };
export {};
// A fixed clock, so the pictures carry no capture date (the monitors print absolute reset times): Tue 13 Jan, 15:00 UTC.
const FIXED = Date.UTC(2026, 0, 13, 15, 0, 0);
const RealDate = Date;
class FixedDate extends RealDate {
  constructor(...args: any[]) { if (args.length) super(...(args as [any])); else super(FIXED); }
  static now() { return FIXED; }
}
(window as any).Date = FixedDate;
