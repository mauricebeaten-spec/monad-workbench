import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
import {workbenchPwa} from './pwa-plugin.ts';
import { loadConfig, runtimeProfile } from '../../packages/domain/config.ts';
import {readOnlyLaunchSetting,dailyLaunchSetting} from './src/read-only-view.ts';
for (const key of Object.keys(process.env)) {
    if (/^(VITE_|PUBLIC_).*(SECRET|KEY|TOKEN|PASSWORD|DATABASE_URL)/i.test(key)) {
        throw new Error(`FORBIDDEN_CLIENT_ENV:${key}`);
    }
}
export default defineConfig(() => { const profile=runtimeProfile(),readOnly=readOnlyLaunchSetting(profile,process.env.MWB_P04_TEST_APPROVAL,process.env.MWB_READ_ONLY_VIEW),daily=dailyLaunchSetting(profile,process.env.MWB_P04_TEST_APPROVAL,process.env.MWB_DAILY_MODE,process.env.MWB_READ_ONLY_VIEW);const core=process.env.MWB_DAILY_CORE_WRITES==='1';
 if(process.env.MWB_DAILY_CORE_WRITES!==undefined&&(!core||!readOnly))throw Error('DAILY_WRITE_WEB_CONFIGURATION_REQUIRED');
 const c = loadConfig(profile); return { define:{'import.meta.env.MWB_DAILY_CORE_WRITES':JSON.stringify(core),'import.meta.env.MWB_READ_ONLY_VIEW':JSON.stringify(readOnly),'import.meta.env.MWB_DAILY_MODE':JSON.stringify(daily)},root: 'apps/web', plugins: [react(), tailwindcss(),workbenchPwa()], server: { host: c.host, port: c.webPort, strictPort: true, proxy: { '/api': { target: `http://127.0.0.1:${c.port}`, changeOrigin: false, headers: {'x-mwb-web-proxy':'1'} } }, headers: { 'Content-Security-Policy': "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self' ws://127.0.0.1:*; frame-ancestors 'none'; base-uri 'self'; form-action 'self'" } }, preview: { host: c.host, port: c.webPort, strictPort: true }, build: { outDir: 'dist', sourcemap: false }, envPrefix: 'PUBLIC_' }; });
