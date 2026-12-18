// node apps-script/auth.test.mjs — runs "EasyPC Auth.gs" against stand-ins for the Apps Script services.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import { createHash, webcrypto as wc } from 'node:crypto';

const { publicKey, privateKey } = await wc.subtle.generateKey(
  { name: 'RSASSA-PKCS1-v1_5', modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: 'SHA-256' }, true, ['sign', 'verify']);
const jwk = { ...(await wc.subtle.exportKey('jwk', publicKey)), kid: 'k1' };

const signed = a => Array.from(a, v => (v > 127 ? v - 256 : v));
let fetches = 0, props = {};
const store = new Map();
const ctx = {
  Utilities: {
    DigestAlgorithm: { SHA_256: 'sha256' },
    computeDigest: (alg, str) => signed(createHash(alg).update(str, 'utf8').digest()),
    base64Decode: s => signed(Buffer.from(s, 'base64')),
    newBlob: bytes => ({ getDataAsString: () => Buffer.from(bytes.map(v => v & 255)).toString('utf8') }),
  },
  CacheService: { getScriptCache: () => ({ get: k => store.get(k) || null, put: (k, v) => store.set(k, v) }) },
  UrlFetchApp: { fetch: () => { fetches++; return { getResponseCode: () => 200, getContentText: () => JSON.stringify({ keys: [jwk] }) }; } },
  PropertiesService: { getScriptProperties: () => ({ getProperty: k => props[k] || null }) },
  ContentService: { MimeType: { JSON: 'json' }, createTextOutput: t => ({ text: t, setMimeType() { return this; } }) },
};
vm.createContext(ctx);
vm.runInContext(fs.readFileSync(new URL('./EasyPC Auth.gs', import.meta.url), 'utf8'), ctx);
const c = (expr) => vm.runInContext(expr, ctx);
const TENANT = c('EASYPC_TENANT_'), CLIENT = c('EASYPC_CLIENT_'), ISSUER = c('EASYPC_ISSUER_');

const b64u = b => Buffer.from(b).toString('base64url');
async function token(claims, kid = 'k1', alg = 'RS256') {
  const h = b64u(JSON.stringify({ alg, kid, typ: 'JWT' })), p = b64u(JSON.stringify(claims));
  const sig = await wc.subtle.sign('RSASSA-PKCS1-v1_5', privateKey, new TextEncoder().encode(`${h}.${p}`));
  return `${h}.${p}.${b64u(sig)}`;
}
const now = Math.floor(Date.now() / 1000);
const good = { aud: CLIENT, iss: ISSUER, tid: TENANT, exp: now + 600, nbf: now - 10, name: 'Ñiño Test' };
const allowed = async (param) => { store.clear(); return ctx.requireEasyPc_({ parameter: param }) === null; };

assert.ok(await allowed({ idt: await token(good) }), 'valid token');
assert.equal(await allowed({ idt: await token({ ...good, aud: 'x' }) }), false, 'wrong audience');
assert.equal(await allowed({ idt: await token({ ...good, tid: 'x' }) }), false, 'wrong tenant');
assert.equal(await allowed({ idt: await token({ ...good, exp: now - 1 }) }), false, 'expired');
assert.equal(await allowed({ idt: await token(good, 'nope') }), false, 'unknown key');
assert.equal(await allowed({ idt: await token(good, 'k1', 'none') }), false, 'alg none');
const t = await token(good), [h, , s] = t.split('.');
assert.equal(await allowed({ idt: `${h}.${b64u(JSON.stringify({ ...good, name: 'evil' }))}.${s}` }), false, 'tampered');
assert.equal(await allowed({}), false, 'nothing sent');
assert.equal(await allowed({ key: 'abc' }), false, 'key when no SERVICE_KEY set');
props.SERVICE_KEY = 'svc-123';
assert.ok(await allowed({ key: 'svc-123' }), 'service key');
assert.equal(await allowed({ key: 'svc-12' }), false, 'wrong service key');
// cache: second check of the same token skips the RSA work and the key fetch
store.clear(); fetches = 0;
const t2 = await token(good);
ctx.requireEasyPc_({ parameter: { idt: t2 } }); ctx.requireEasyPc_({ parameter: { idt: t2 } });
assert.equal(fetches, 1, 'keys fetched once, token cached');
console.log('EasyPC Auth.gs: all 12 checks passed');
