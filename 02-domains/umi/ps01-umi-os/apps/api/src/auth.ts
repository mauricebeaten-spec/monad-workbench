import {admissionCurrent,pgReadOnly} from '../../../packages/domain/pg-admission';
import { betterAuth } from 'better-auth/minimal';
import {bearer} from 'better-auth/plugins/bearer';
import { drizzleAdapter } from 'better-auth/adapters/drizzle';
import { drizzle } from 'drizzle-orm/node-postgres';
import type { Pool } from 'pg';
import * as schema from '../../../packages/domain/auth-schema';
import { hashToken } from '../../../packages/domain/security';
import { profiles, type Config } from '../../../packages/domain/config';
// Better Auth owns credential verification and cookies. The adapter stores only
// HMAC session indexes: a database read cannot supply a usable bearer token.
function hashSessions(adapter: any, secret: string): any {
    return new Proxy(adapter, { get(target, key) {
            const method = target[key];
            if (typeof method !== 'function')
                return method;
            if (key === 'transaction')
                return (fn: any) => method.call(target, (tx: any) => fn(hashSessions(tx, secret)));
            return async (args: any, ...rest: any[]) => {
                if (args?.model !== 'session')
                    return method.call(target, args, ...rest);
                let raw: string | undefined;
                const copy = { ...args };
                if (args.where)
                    copy.where = args.where.map((w: any) => { if (w.field !== 'token')
                        return w; if (typeof w.value !== 'string')
                        throw new Error('SESSION_TOKEN_QUERY_REJECTED'); raw = w.value; return { ...w, value: hashToken(w.value, secret) }; });
                for (const field of ['data', 'update'])
                    if (args[field]?.token) {
                        raw = args[field].token;
                        copy[field] = { ...args[field], token: hashToken(raw!, secret) };
                    }
                // Scope only the adapter read. The surrounding getSession can still renew or delete.
                const value = key === 'findOne' && raw !== undefined && !admissionCurrent()
                    ? await pgReadOnly(() => method.call(target, copy, ...rest))
                    : await method.call(target, copy, ...rest);
                return value && raw && !Array.isArray(value) ? { ...value, token: raw } : value;
            };
        } });
}
export function makeAuth(pool: Pool, config: Config, diagnosticLogger?: any, restoreTarget=false) {
    process.env.BETTER_AUTH_TELEMETRY = 'false';
    process.env.BETTER_AUTH_TELEMETRY_DEBUG = 'false';
    delete process.env.BETTER_AUTH_TELEMETRY_ENDPOINT;
    const base = drizzleAdapter(drizzle(pool, { schema }), { provider: 'pg', schema });
    const auth = betterAuth({ appName: 'Monad Workbench', baseURL: config.origin, basePath: '/api/auth', secret: config.secret,
        plugins:config.purpose==='automation'?[bearer()]:[],
        database: (options: any) => hashSessions(base(options), config.secret),
        emailAndPassword: { enabled: true, disableSignUp: true, minPasswordLength: 14 },
        trustedOrigins: [config.origin], session: { expiresIn: 60 * 60 * 12, updateAge: 60 * 30, deferSessionRefresh:restoreTarget, cookieCache: { enabled: false } },
        advanced: { useSecureCookies: !config.localHttp, cookiePrefix: profiles[config.profile].cookiePrefix, defaultCookieAttributes: { httpOnly: true, sameSite: 'strict', secure: !config.localHttp } },
        rateLimit: { enabled: true, window: 60, max: 20 }, logger: diagnosticLogger ?? { disabled: true }, telemetry:{enabled:false,debug:false}
    });
    return auth;
}
