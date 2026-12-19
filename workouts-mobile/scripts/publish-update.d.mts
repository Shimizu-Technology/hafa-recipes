// Types for the plain-ESM guard logic in scripts/publish-update.mjs, used by lib/publish-update.test.ts.
export type Channel = "development" | "preview" | "production";
export type Platform = "ios" | "android" | "all";
export type PublishOptions = { channel: Channel; environment: Channel; message?: string; platform: Platform; yes: boolean; allowOffMain: boolean; skipEnvCheck: boolean; dryRun: boolean };
export type EnvListing = { available: string[]; secret: string[] };
export declare const CHANNELS: readonly Channel[];
export declare const REQUIRED_SERVER_KEYS: readonly string[];
export declare const OPTIONAL_SERVER_KEYS: readonly string[];
export declare function parseArgs(argv: string[]): PublishOptions;
export declare function guardProblems(input: { porcelain: string; head: string; originMain: string; allowOffMain: boolean }): string[];
export declare function profileForChannel(easJson: unknown, channel: string): { name: string; env: Record<string, string> };
export declare function publishEnv(parentEnv: Record<string, string | undefined>, profileEnv: Record<string, string>): Record<string, string | undefined>;
export declare function parseEnvList(output: string, environment: string): EnvListing | null;
export declare function envCheck(listed: EnvListing, required?: readonly string[], optional?: readonly string[]): { present: string[]; missing: string[]; absent: string[]; secret: string[] };
export declare function easUpdateArgs(input: { channel: string; environment: string; message: string; platform: string }): string[];
export declare function confirmed(answer: string, channel: string): boolean;
