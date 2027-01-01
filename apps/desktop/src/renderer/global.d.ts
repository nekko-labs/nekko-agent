import type { NekkoApi } from '@nekko-agent/shared';

declare global {
  interface Window {
    nekko: NekkoApi;
    /**
     * The window-chrome bridge, present only in the Electron shell (see
     * `chrome.ts`). Absent in a browser tab and in the Capacitor builds, which
     * have chrome of their own.
     */
    nekkoChrome?: {
      reportNotificationVisibility: (report: import('../notificationVisibility.js').NotificationVisibilityReport) => void;
      reportLanguage?: (lang: string, pack?: Readonly<Record<string, string>>) => void;
      deepLinksReady?: () => void;
      postBillingNotice?: (kind: string, id: string) => void;
      platform: string;
      systemLanguages?: readonly string[];
      titleBarHeight: number;
      setTitleBarOverlay: (theme: { color: string; symbolColor: string; paper?: string }) => void;
      setPageZoom: (factor: number) => void;
    };
  }
}

export {};
