import { readFileSync } from 'node:fs';
import path from 'node:path';
import {storageSettings,allowedLocalOrigin} from './storage-backend.ts';

export type Profile = 'manual' | 'integration' | 'e2e' | 'closure';
export type TestProfile = Exclude<Profile, 'manual'>;
// Fresh first-run acceptance fixtures are separate databases, never resets.
const closureRun = process.env.MWB_CLOSURE_ID || '';
if(closureRun && !/^[a-f0-9]{8}$/.test(closureRun))throw new Error('CLOSURE_ID_REFUSED');
const closureSuffix=closureRun?'_'+closureRun:'';
// The approved original e2e instance may select only this loopback Web port.
const e2eWebPortOverride = process.env.MWB_E2E_WEB_PORT;
if (e2eWebPortOverride !== undefined && e2eWebPortOverride !== '60443') throw new Error('E2E_WEB_PORT_OVERRIDE_REFUSED');
const e2eWebPort = e2eWebPortOverride === '60443' ? 60443 : 5188;
export const profiles = {
    manual: { database: 'mwb_dev', appRole: 'mwb_app', workerRole: 'mwb_worker', migratorRole: 'mwb_migrator', port: 4317, webPort: 5177, configFile: 'config.json', cookiePrefix: 'mwb' },
    integration: { database: 'mwb_test', appRole: 'mwb_int_app', workerRole: 'mwb_int_worker', migratorRole: 'mwb_int_migrator', port: 4319, webPort: 5179, configFile: 'integration-config.json', cookiePrefix: 'mwb_int' },
    e2e: { database: 'mwb_e2e', appRole: 'mwb_e2e_app', workerRole: 'mwb_e2e_worker', migratorRole: 'mwb_e2e_migrator', port: 4348, webPort: e2eWebPort, configFile: 'e2e-config.json', cookiePrefix: 'mwb_e2e' },
    closure: { database: 'mwb_e2e_closure'+closureSuffix, appRole: 'mwb_closure'+closureSuffix+'_app', workerRole: 'mwb_closure'+closureSuffix+'_worker', migratorRole: 'mwb_closure'+closureSuffix+'_migrator', port: 4320, webPort: 5180, configFile: 'closure'+closureSuffix+'-config.json', cookiePrefix: 'mwb_closure' }
} as const;
export function resolveProfile(value: Profile | boolean = false): Profile {
    if (value === true) return 'integration';
    if (value === false) return 'manual';
    if (value !== 'manual' && value !== 'integration' && value !== 'e2e' && value !== 'closure') throw new Error('UNKNOWN_PROFILE_REFUSED');
    return value;
}
export function runtimeProfile(): Profile {
    if (process.env.MWB_TEST === '1' && !process.env.MWB_PROFILE) throw new Error('LEGACY_TEST_PROFILE_REFUSED_USE_MWB_PROFILE');
    return resolveProfile((process.env.MWB_PROFILE ?? 'manual') as Profile);
}
export type Config = {
    profile: Profile;
    purpose: 'manual' | 'automation';
    instanceId: string;
    appEnv: 'local';
    host: '127.0.0.1';
    port: number;
    webPort: number;
    origin: string;
    databaseUrl: string;
    workerUrl: string;
    secret: string;
    localHttp: boolean;
};
export function parseConfig(v: Record<string, unknown>): Config {
    const fail = (key: string): never => { throw new Error(`INVALID_LOCAL_CONFIG:${key}`); };
    const profile = v.PROFILE ?? (v.DATA_PURPOSE === 'manual' ? 'manual' : undefined);
    if (profile !== 'manual' && profile !== 'integration' && profile !== 'e2e' && profile !== 'closure') fail('PROFILE');
    const selected = profile as Profile, target = profiles[selected];
    const purpose = selected === 'manual' ? 'manual' : 'automation';
    if (v.DATA_PURPOSE !== purpose) fail('DATA_PURPOSE');
    if (v.APP_ENV !== 'local') fail('APP_ENV_P01_ONLY');
    if (v.HOST !== '127.0.0.1') fail('HOST');
    for (const k of ['LIVE_AI_ENABLED', 'EXTERNAL_FETCH_ENABLED', 'EXTERNAL_WRITE_ENABLED', 'NOTIFICATIONS_ENABLED', 'INVITE_DELIVERY_ENABLED', 'PRODUCTION_APPROVED']) if (v[k] !== false) fail(k);
    if (v.MODEL_MODE !== 'fake' || v.OBJECT_STORAGE_MODE !== 'local_private') fail('ADAPTER_MODE');
    if (typeof v.AUTH_SECRET !== 'string' || v.AUTH_SECRET.length < 48) fail('AUTH_SECRET');
    if (v.LOCAL_HTTP_ONLY !== true) fail('LOCAL_HTTP_ONLY');
    if (typeof v.INSTANCE_ID !== 'string' || !/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/.test(v.INSTANCE_ID)) fail('INSTANCE_ID');
    const port = Number(v.PORT), webPort = Number(v.WEB_PORT);
    if (port !== target.port || webPort !== target.webPort) fail('INSTANCE_PORT_DATABASE');
    const origin = String(v.APP_PUBLIC_ORIGIN);
    if (!allowedLocalOrigin(origin,`http://127.0.0.1:${target.webPort}`,storageSettings().backend,process.env.MWB_PRIVATE_HTTPS_ORIGIN)) fail('ORIGIN');
    for (const [key, role] of [['DATABASE_URL', target.appRole], ['WORKER_DATABASE_URL', target.workerRole]]) {
        let u: URL;
        try { u = new URL(String(v[key])); } catch { fail(key); }
        if (u!.protocol !== 'postgresql:' || u!.hostname !== '127.0.0.1' || u!.port !== '55455' || u!.pathname !== '/' + target.database || !u!.password || u!.search || u!.hash) fail(key);
        if (u!.username !== role) fail('DATABASE_ROLE');
    }
    return { profile: selected, purpose, instanceId: String(v.INSTANCE_ID), appEnv: 'local', host: '127.0.0.1', port, webPort, origin, databaseUrl: String(v.DATABASE_URL), workerUrl: String(v.WORKER_DATABASE_URL), secret: String(v.AUTH_SECRET), localHttp: origin.startsWith('http:') };
}
export function loadConfig(value: Profile | boolean = false): Config {
    const profile = resolveProfile(value);
    let raw;
    try { raw = JSON.parse(readFileSync(path.resolve(storageSettings().root,'runtime', profiles[profile].configFile), 'utf8').replace(/^\uFEFF/, '')); }
    catch { throw new Error('LOCAL_CONFIG_MISSING_RUN_LOCAL_INIT'); }
    if (storageSettings().backend === 'windows_bridge' && profile === 'e2e' && e2eWebPortOverride === '60443') {
        if (raw.PROFILE !== 'e2e' || Number(raw.WEB_PORT) !== 5188 || raw.APP_PUBLIC_ORIGIN !== 'http://127.0.0.1:5188') throw new Error('E2E_WEB_PORT_SOURCE_MISMATCH');
        raw = { ...raw, WEB_PORT: e2eWebPort, APP_PUBLIC_ORIGIN: `http://127.0.0.1:${e2eWebPort}` };
    }
    const result = parseConfig(raw);
    if (result.profile !== profile) throw new Error('CONFIG_PROFILE_MISMATCH');
    return result;
}
