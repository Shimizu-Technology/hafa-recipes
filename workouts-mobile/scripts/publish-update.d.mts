// Types for the plain-ESM guard logic in scripts/publish-update.mjs, used by lib/publish-update.test.ts.
export type Channel = "development" | "preview" | "production";
export type Platform = "ios" | "android" | "all";
export type PublishOptions = { channel: Channel; environment: Channel; message?: string; platform: Platform; yes: boolean; allowOffMain: boolean; dryRun: boolean };
export declare const CHANNELS: readonly Channel[];
export declare function parseArgs(argv: string[]): PublishOptions;
export declare function guardProblems(input: { porcelain: string; head: string; originMain: string; allowOffMain: boolean }): string[];
export declare function easUpdateArgs(input: { channel: string; environment: string; message: string; platform: string }): string[];
export declare function confirmed(answer: string, channel: string): boolean;
