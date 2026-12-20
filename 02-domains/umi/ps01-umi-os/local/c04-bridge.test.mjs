import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs/promises';
import path from 'node:path';
import {randomUUID} from 'node:crypto';
import {localWatch,decodeFeed} from './c04/watch.mjs';
import {endpointManifest,receivers} from './c04/endpoints.mjs';
import {startInbox} from './c02-inbox.mjs';
import {startConsole} from './c02/service.mjs';
import {signature} from '../../../../01-kernel/privacy-gate/delivery.mjs';

const base=Date.parse('2026-01-01T12:00:00Z');
const run={observed_at:new Date(base).toISOString(),expected:1,attempted:1,parsed:1,valid:1,evidenced:1,compared:1,added:0,http406:0,repeat_runs:0,window_runs:1,api_cost:0,opportunities:null,converted:null};
const buffer=value=>Buffer.from(JSON.stringify(value));

test('独立模式下 decodeFeed 拒绝未注册来源通道',()=>{
  assert.throws(()=>decodeFeed(buffer({source:'work',version:1,duration_ms:12,policy:{expected:1,max_age_seconds:60,api_budget:0},run}),'work',base));
});

test('独立三来源清单、HTTP 签收、本机监工与 PG17 一起工作',async t=>{
  const inbox=await startInbox(true);
  const dir=await fs.mkdtemp(path.join(inbox.dir,'c04-test-'));
  let now=base;
  const localMonitor=localWatch(dir,{clock:()=>now});
  const cfg={port:44395,origin:'http://127.0.0.1:4349',authBase:'http://127.0.0.1:4349',ownerId:randomUUID(),origins:receivers,stateDir:path.join(dir,'state'),vaultDir:path.join(dir,'vault')};
  let app;
  t.after(async()=>{try{await app?.close();}finally{inbox.stop();await fs.rm(dir,{recursive:true,force:true});}});
  app=await startConsole(cfg,{...inbox,localMonitor});
  assert.equal((await app.inject('/api/umi/ready')).json().release,'C04');
  const config=endpointManifest(inbox.keys);
  assert.deepEqual(Object.keys(config.hmac_keys),['work','ops','external']);
  assert.equal(config.receiver_url,'http://127.0.0.1:4351/api/umi/inbox');
  assert.throws(()=>endpointManifest({...inbox.keys,ops:inbox.keys.work}));
});
