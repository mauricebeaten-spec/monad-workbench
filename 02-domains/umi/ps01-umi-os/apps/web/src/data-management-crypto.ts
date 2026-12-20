// The authenticated envelope contains a POSIX USTAR archive. Open entries only in
// memory and expose their names after both GCM authentication and manifest checks.
const encoder = new TextEncoder();
const decoder = new TextDecoder('utf-8', { fatal: true });
const magic = encoder.encode('MWBEXP1\n');
const block = 512;

export type ManifestFile = { path: string; size_bytes: number; sensitivity: string; sha256: string };
type Listing = { files: ManifestFile[]; items: number; skipped: number };
export type VerifiedArchive = Listing & { file: (path: string) => Blob | undefined; close: () => void };

async function derive(password: string, salt: Uint8Array<ArrayBuffer>) {
    const input = encoder.encode(password);
    try {
        const source = await crypto.subtle.importKey('raw', input, 'PBKDF2', false, ['deriveBits']);
        return new Uint8Array(await crypto.subtle.deriveBits({ name: 'PBKDF2', salt, iterations: 600000, hash: 'SHA-256' }, source, 256));
    } finally { input.fill(0); }
}
const base64url = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
export async function keyHeaders(password: string, salt: Uint8Array<ArrayBuffer>) {
    const raw = await derive(password, salt);
    try { return { 'X-MWB-Export-Key': base64url(raw), 'X-MWB-Export-Salt': base64url(salt) }; }
    finally { raw.fill(0); }
}
function invalid(): never { throw Error('INVALID_ARCHIVE'); }
function tarText(bytes: Uint8Array) {
    const end = bytes.indexOf(0);
    return decoder.decode(end === -1 ? bytes : bytes.subarray(0, end));
}
function octal(bytes: Uint8Array) {
    const text = tarText(bytes).trim();
    if (!/^[0-7]+$/.test(text)) return invalid();
    const value = Number.parseInt(text, 8);
    if (!Number.isSafeInteger(value)) return invalid();
    return value;
}
function entries(bytes: Uint8Array<ArrayBuffer>) {
    const files = new Map<string, Uint8Array<ArrayBuffer>>();
    for (let offset = 0; offset + block <= bytes.length;) {
        const h = bytes.subarray(offset, offset + block);
        if (h.every(b => b === 0)) {
            if (offset + block * 2 > bytes.length || bytes.length % block || !bytes.subarray(offset).every(b => b === 0)) return invalid();
            return files;
        }
        const sum = h.reduce((total, n, i) => total + (i >= 148 && i < 156 ? 32 : n), 0);
        if (tarText(h.subarray(257, 263)) !== 'ustar' || (h[156] !== 0 && h[156] !== 48) || octal(h.subarray(148, 156)) !== sum) return invalid();
        const prefix = tarText(h.subarray(345, 500));
        const path = (prefix ? prefix + '/' : '') + tarText(h.subarray(0, 100));
        if (/[\\:\u0000-\u001f]/.test(path) || path.split('/').some(s => !s || s === '..' || s === '.') || files.has(path)) return invalid();
        const size = octal(h.subarray(124, 136)), start = offset + block;
        if (size > bytes.length - start) return invalid();
        files.set(path, bytes.subarray(start, start + size));
        offset = start + Math.ceil(size / block) * block;
    }
    return invalid();
}
async function verify(contents: Uint8Array<ArrayBuffer>): Promise<VerifiedArchive> {
    const actual = entries(contents), listing = actual.get('manifest.json');
    if (!listing) return invalid();
    const json = JSON.parse(decoder.decode(listing));
    if (json?.schema !== 'mwb.export.v1' || !Array.isArray(json.files) || !Array.isArray(json.records) || !Array.isArray(json.skipped) ||
        !Number.isSafeInteger(json.items) || json.items < 0 || json.records.length !== json.items) return invalid();
    actual.delete('manifest.json');
    if (json.files.length !== actual.size) return invalid();
    const files: ManifestFile[] = [];
    const parts = new Map<string, Uint8Array<ArrayBuffer>>([['manifest.json', listing]]);
    for (const record of json.files) {
        const bytes = actual.get(record?.path);
        if (!bytes || bytes.length !== record.size || !/^S[0-3]$/.test(record.sensitivity) ||
            typeof record.sha256 !== 'string' || !/^[a-f0-9]{64}$/i.test(record.sha256)) return invalid();
        const hash = Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes)), b => b.toString(16).padStart(2, '0')).join('');
        if (hash !== record.sha256.toLowerCase()) return invalid();
        actual.delete(record.path);
        parts.set(record.path, bytes);
        files.push({ path: record.path, size_bytes: bytes.length, sensitivity: record.sensitivity, sha256: hash });
    }
    return { files, items: json.items, skipped: json.skipped.length,
        file(path) { const part = parts.get(path); return part && new Blob([part], { type: 'application/octet-stream' }); },
        close() { contents.fill(0); parts.clear(); } };
}
export async function openArchive(file: File, password: string): Promise<VerifiedArchive> {
    const envelope = new Uint8Array(await file.arrayBuffer());
    const prefixSize = magic.length + 16 + 12 + 16;
    if (envelope.length < prefixSize + 2 * block || !magic.every((b, i) => b === envelope[i])) return invalid();
    const raw = await derive(password, envelope.slice(8, 24));
    try {
        const key = await crypto.subtle.importKey('raw', raw, 'AES-GCM', false, ['decrypt']);
        const input = new Uint8Array(envelope.length - 36);
        input.set(envelope.subarray(prefixSize));
        input.set(envelope.subarray(36, prefixSize), input.length - 16);
        const plain = new Uint8Array(await crypto.subtle.decrypt({
            name: 'AES-GCM', iv: envelope.subarray(24, 36), additionalData: magic, tagLength: 128
        }, key, input));
        try { return await verify(plain); } catch (e) { plain.fill(0); throw e; }
    } finally { raw.fill(0); }
}
