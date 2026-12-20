import {runWorker} from '../../apps/worker/src/main.ts';

// Connection credentials exist only in the child process and its private IPC.
process.once('message',async cfg=>{
  try {await runWorker(cfg);}
  catch {process.stderr.write('C02_WORKER_START_FAILED\n');process.exitCode=1;}
});
