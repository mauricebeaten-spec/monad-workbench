import fs from 'node:fs';
import geometry from './vendor/geometry.cjs';

globalThis.DOMMatrix = geometry.DOMMatrix;
// The pinned PDF.js release uses these ECMAScript methods on Node 24.
if (!Uint8Array.prototype.toHex) {
    Object.defineProperty(Uint8Array.prototype, 'toHex', {
        configurable: true, writable: true,
        value() { return Buffer.from(this.buffer, this.byteOffset, this.byteLength).toString('hex'); },
    });
}
for (const collection of [Map.prototype, WeakMap.prototype]) {
    if (collection.getOrInsertComputed) continue;
    Object.defineProperty(collection, 'getOrInsertComputed', {
        configurable: true, writable: true,
        value(key, compute) {
            if (typeof compute !== 'function') throw new TypeError('Expected callback');
            if (this.has(key)) return this.get(key);
            const result = compute(key);
            this.set(key, result);
            return result;
        },
    });
}
console.log = console.warn = () => {};
const cmapRoot = new URL('./vendor/cmaps/', import.meta.url);
const distribution = JSON.parse(fs.readFileSync(new URL('./vendor/VERSIONS.json', import.meta.url), 'utf8'));

const maxBytes = 50 * 1024 * 1024;
function readInputPipe() {
    const pieces = [];
    let total = 0;
    for (;;) {
        const block = Buffer.allocUnsafe(64 * 1024);
        const count = fs.readSync(0, block, 0, block.length, null);
        if (!count) break;
        total += count;
        if (total > maxBytes) throw Error('DOCUMENT_LIMIT');
        pieces.push(block.subarray(0, count));
    }
    return Buffer.concat(pieces, total);
}

let preloadedCMaps;
class BundledCMaps {
    async fetch({kind, filename}) {
        if (kind !== 'cMapUrl' || !/^[A-Za-z0-9_-]+\.bcmap$/.test(filename) ||
            !Object.hasOwn(distribution.files, 'cmaps/' + filename)) throw Error('UNSUPPORTED_PDF_RESOURCE');
        const bytes = preloadedCMaps ? preloadedCMaps.get(filename) : fs.readFileSync(new URL(filename, cmapRoot));
        if (!bytes) throw Error('UNSUPPORTED_PDF_RESOURCE');
        return new Uint8Array(bytes);
    }
}

export async function extractPdf(installSandbox) {
    let document;
    let phase='load';
    try {
        const {getDocument} = await import('./vendor/pdf.mjs');
        if (installSandbox) {
            phase='sandbox';
            globalThis.pdfjsWorker = await import('./vendor/pdf.worker.mjs');
            preloadedCMaps = new Map(Object.keys(distribution.files)
                .filter(name => /^cmaps\/[A-Za-z0-9_-]+\.bcmap$/.test(name))
                .map(name => [name.slice('cmaps/'.length), fs.readFileSync(new URL(name.slice('cmaps/'.length), cmapRoot))]));
            installSandbox();
        }
        phase='input';
        const bytes = installSandbox ? readInputPipe() : fs.readFileSync(0);
        if (!bytes.subarray(0,5).equals(Buffer.from('%PDF-'))) throw Error('DOCUMENT_TYPE_MISMATCH');
        phase='open';
        document = await getDocument({data:new Uint8Array(bytes), isEvalSupported:false, useWasm:false,
            useWorkerFetch:false, disableFontFace:true, useSystemFonts:false, disableAutoFetch:true,
            disableStream:true, disableRange:true, stopAtErrors:true, verbosity:0,
            BinaryDataFactory:BundledCMaps, cMapUrl:cmapRoot.href, cMapPacked:true}).promise;
        phase='policy';
        if (document.numPages > 1000) throw Error('DOCUMENT_LIMIT');
        if (await document.hasJSActions() || Object.keys(await document.getAttachments() || {}).length || (await document.getOpenAction())?.action)
            throw Error('UNSAFE_DOCUMENT');
        const fragments = [];
        let chars = 0;
        for (let page=1; page<=document.numPages; page++) {
            phase='page';
            const current = await document.getPage(page);
            const annotations = await current.getAnnotations();
            if (annotations.some(a => a.url || a.unsafeUrl || a.attachment || a.actions || ['FileAttachment','RichMedia','Screen','Movie','Sound','Widget'].includes(a.subtype))) throw Error('UNSAFE_DOCUMENT');
            phase='text';
            const content = await current.getTextContent();
            for (const [position,item] of content.items.entries()) {
                if (typeof item.str!=='string' || !item.str.trim()) continue;
                chars+=item.str.length;
                if (chars>750000 || fragments.length>=12000) throw Error('DOCUMENT_LIMIT');
                fragments.push({page,location:{item:position+1,transform:item.transform,width:item.width,height:item.height},text:item.str});
            }
            current.cleanup();
        }
        fs.writeFileSync(1, JSON.stringify({status:fragments.length?'TEXT':'NO_TEXT_LAYER',page_basis:'PDF_PHYSICAL',fragments,
            isolation:installSandbox?'seccomp':'landlock'}));
    } catch (e) {
        fs.writeFileSync(2, 'PDF_FAILURE '+phase+' '+(['TypeError','RangeError','ReferenceError','InvalidPDFException','PasswordException'].includes(e?.name)?e.name:'rejected')+'\n');
        const safe=['DOCUMENT_LIMIT','DOCUMENT_TYPE_MISMATCH','UNSAFE_DOCUMENT'];
        fs.writeFileSync(1, JSON.stringify({error:phase==='sandbox'?'PARSER_SANDBOX_UNAVAILABLE':safe.includes(e?.message)?e.message:'DOCUMENT_INVALID'}));
        process.exitCode=1;
    } finally {
        await document?.destroy();
    }
}

if (import.meta.main) await extractPdf();
