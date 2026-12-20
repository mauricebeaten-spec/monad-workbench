import {createRequire} from 'node:module';
import {extractPdf} from './pdf-text.mjs';

const require = createRequire(import.meta.url);
let sandbox;
await extractPdf(() => {
    sandbox = require('./pdf-seccomp.node');
    sandbox.install();
});
if (sandbox) sandbox.finish(process.exitCode ?? 0);
