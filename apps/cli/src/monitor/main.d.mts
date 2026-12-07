// Types for main.mjs: the monitor is plain JavaScript so `npm run dev` can
// import it from source; the CLI's TypeScript reads it through this file.

export declare function defaultDataDir(): string;
export declare function feedDir(flag?: string, dataDir?: string): string;
export declare function monitorSettingsFile(): string;
export declare function runMonitor(opts?: { feed?: string; dataDir?: string }): Promise<number>;
