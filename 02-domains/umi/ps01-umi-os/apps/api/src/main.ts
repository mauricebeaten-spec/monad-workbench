import { loadConfig, runtimeProfile } from '../../../packages/domain/config';
import { createApp } from './app';
import {installLocalNetworkBoundary} from '../../../packages/domain/local-network';
import {installShutdown,safeFailure} from '../../../ops/service-runtime.mjs';
installLocalNetworkBoundary();
try {
    const cfg = loadConfig(runtimeProfile());
    const { app } = await createApp(cfg);
    await app.listen({ host: cfg.host, port: cfg.port });
    console.log(`API_READY 127.0.0.1:${cfg.port} P01_LOCAL_FAKE`);
    installShutdown(process.env.MWB_SERVICE_ID,()=>app.close());
    if(!process.env.MWB_SERVICE_ID)for (const signal of ['SIGINT', 'SIGTERM'] as const)
        process.on(signal, () => void app.close().then(() => process.exit(0)));
}
catch (e) {
    console.error(JSON.stringify({event:'api_startup_refused',...safeFailure(e)}));
    process.exitCode = 1;
}
