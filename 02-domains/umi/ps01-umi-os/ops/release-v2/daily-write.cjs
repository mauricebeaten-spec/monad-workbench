'use strict';
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const {dailyWriteAction} = require(path.resolve('packages/contracts/daily-writes.mjs'));
const {aiRequestPath, logAiRequest} = require(path.resolve('packages/domain/ai-request-log.mjs'));
const maintenanceFile = process.env.MWB_RELEASE_MAINTENANCE;
if (!maintenanceFile || !path.isAbsolute(maintenanceFile) || process.env.MWB_DAILY_MODE !== '1' ||
    process.env.MWB_DAILY_CORE_WRITES !== '1' || process.env.PGOPTIONS !== '-c default_transaction_read_only=on') {
  throw Error('DAILY_WRITE_CONFIGURATION_REQUIRED');
}
const emit = http.Server.prototype.emit;
http.Server.prototype.emit = function(event, ...args) {
  if (event === 'request') {
    const [req, res] = args;
    let maintenance = true;
    try { fs.statSync(maintenanceFile); }
    catch (error) { maintenance = error.code !== 'ENOENT'; }
    const read = ['GET', 'HEAD', 'OPTIONS'].includes(req.method);
    const health = req.method === 'GET' && ['/api/health', '/api/v1/health/ready'].includes(req.url);
    res.setHeader('x-mwb-release-access', 'daily-core');
    if (maintenance ? !health : req.headers['x-mwb-operation'] !== undefined || (!read && !dailyWriteAction(req.method, req.url))) {
      const status = maintenance ? 503 : 403;
      const error = maintenance ? 'RELEASE_MAINTENANCE' : 'RELEASE_READ_ONLY';
      if (process.env.MVP06_STORAGE_ROOT && aiRequestPath(req.method, req.url)) {
        logAiRequest(path.join(process.env.MVP06_STORAGE_ROOT, 'runtime'), req.method, req.url, status, error);
      }
      res.writeHead(status, {'content-type':'application/json','cache-control':'no-store'});
      res.end(JSON.stringify({error}));
      return true;
    }
  }
  return emit.call(this, event, ...args);
};
