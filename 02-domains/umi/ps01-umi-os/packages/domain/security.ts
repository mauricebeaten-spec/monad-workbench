import { createHmac, timingSafeEqual, createHash } from 'node:crypto';
export const hashToken = (value: string, secret: string) => `h1:${createHmac('sha256', secret).update(value).digest('hex')}`;
export function constantEqual(a: string, b: string) { const aa = Buffer.from(a), bb = Buffer.from(b); return aa.length === bb.length && timingSafeEqual(aa, bb); }
export function canonical(value: unknown): string { if (Array.isArray(value))
    return `[${value.map(canonical).join(',')}]`; if (value && typeof value === 'object')
    return `{${Object.keys(value).sort().map(k => `${JSON.stringify(k)}:${canonical((value as Record<string, unknown>)[k])}`).join(',')}}`; return JSON.stringify(value); }
export const payloadHash = (value: unknown) => createHash('sha256').update(canonical(value)).digest('hex');
export class AppError extends Error {
    constructor(public status: number, public code: string,public details?:Record<string,unknown>) { super(code); }
}
