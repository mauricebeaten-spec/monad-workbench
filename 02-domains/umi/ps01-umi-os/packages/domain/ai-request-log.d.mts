type Metadata = { entry?: string; characters?: number; resultCode?: unknown };

export function aiRequestPath(method: string, url: string): string | undefined;
export function prepareTriageAudit(runtime: string, qwen: boolean): void;
export function noteAiRequest(request: object, metadata: Metadata): void;
export function aiRequestDetails(request: object): Metadata | undefined;
export function logAiRequest(runtime: string, method: string, url: string, status: number,
    resultCode: unknown, metadata?: Metadata): void;
