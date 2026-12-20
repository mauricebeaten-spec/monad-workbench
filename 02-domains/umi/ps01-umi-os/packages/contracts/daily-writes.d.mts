export const writeRoutes: ReadonlyArray<readonly [string, string, string]>;
export function dailyWriteAction(method: string, rawUrl: string): string | undefined;
export function allowsDailyWrite(action: string | undefined, body: unknown): boolean;
