/**
 * EasyPC Auth: only signed-in EasyPC Microsoft accounts (or a service key) get data.
 *
 * Add this file to each Content Dashboard Apps Script project, then put these two
 * lines at the very top of doGet(e) and of doPost(e):
 *
 *   const denied = requireEasyPc_(e);
 *   if (denied) return denied;
 *
 * The dashboard sends the user's Microsoft ID token as ?idt=... on every call.
 * Scripts and tools without a browser sign-in (auto-update) send ?key=... instead,
 * matching the Script Property SERVICE_KEY (set it in Project Settings > Script
 * Properties; leave it unset in projects nothing else calls).
 */
const EASYPC_TENANT_ = '973ec11f-980d-4bd7-9443-fe528f0a752b';
const EASYPC_CLIENT_ = '5368e2d5-1a9c-4fc3-ba61-27eaaa96399d'; // Content Dashboard app registration
const EASYPC_ISSUER_ = 'https://login.microsoftonline.com/' + EASYPC_TENANT_ + '/v2.0';
const EASYPC_JWKS_ = 'https://login.microsoftonline.com/' + EASYPC_TENANT_ + '/discovery/v2.0/keys';

function requireEasyPc_(e) {
  const p = (e && e.parameter) || {};
  const svc = PropertiesService.getScriptProperties().getProperty('SERVICE_KEY');
  if (svc && p.key && p.key === svc) return null;
  if (p.idt && easyPcTokenOk_(p.idt)) return null;
  return ContentService.createTextOutput(JSON.stringify({ status: 'error', message: 'Sign in required' }))
    .setMimeType(ContentService.MimeType.JSON);
}

function easyPcTokenOk_(token) {
  const cache = CacheService.getScriptCache();
  const tag = 'idt:' + easyPcHex_(Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, token));
  if (cache.get(tag)) return true;
  try {
    const parts = token.split('.');
    if (parts.length !== 3) return false;
    const header = JSON.parse(easyPcB64Text_(parts[0]));
    const claims = JSON.parse(easyPcB64Text_(parts[1]));
    if (header.alg !== 'RS256' || !header.kid) return false;
    const now = Math.floor(Date.now() / 1000);
    if (claims.aud !== EASYPC_CLIENT_ || claims.iss !== EASYPC_ISSUER_ || claims.tid !== EASYPC_TENANT_) return false;
    if (!(claims.exp > now) || (claims.nbf && claims.nbf > now + 300)) return false;

    let jwk = easyPcKeys_(false).find(function (k) { return k.kid === header.kid; });
    if (!jwk) jwk = easyPcKeys_(true).find(function (k) { return k.kid === header.kid; }); // keys rotate
    if (!jwk || !easyPcRs256Ok_(parts[0] + '.' + parts[1], parts[2], jwk)) return false;

    // remember a good token until it expires (cache max is 6 hours)
    cache.put(tag, '1', Math.max(1, Math.min(21600, claims.exp - now)));
    return true;
  } catch (err) {
    return false;
  }
}

function easyPcKeys_(force) {
  const cache = CacheService.getScriptCache();
  const hit = !force && cache.get('easypc_jwks');
  if (hit) return JSON.parse(hit);
  const res = UrlFetchApp.fetch(EASYPC_JWKS_, { muteHttpExceptions: true });
  if (res.getResponseCode() !== 200) return [];
  const keys = JSON.parse(res.getContentText()).keys || [];
  cache.put('easypc_jwks', JSON.stringify(keys), 21600);
  return keys;
}

// RSASSA-PKCS1-v1_5 with SHA-256, done with BigInt because Apps Script has no RSA verify.
function easyPcRs256Ok_(signingInput, sigB64, jwk) {
  const n = easyPcBig_(easyPcB64Bytes_(jwk.n));
  const exp = easyPcBig_(easyPcB64Bytes_(jwk.e));
  const sig = easyPcBig_(easyPcB64Bytes_(sigB64));
  if (sig >= n) return false;
  // BigInt(1) not 1n: the Apps Script editor rejects BigInt literals on save.
  const ZERO = BigInt(0), ONE = BigInt(1);
  let m = ONE, b = sig % n, x = exp;
  while (x > ZERO) { if (x & ONE) m = (m * b) % n; b = (b * b) % n; x >>= ONE; }
  const nBytes = easyPcB64Bytes_(jwk.n);
  while (nBytes.length && nBytes[0] === 0) nBytes.shift();
  const k = nBytes.length;
  let em = m.toString(16);
  while (em.length < k * 2) em = '0' + em;
  const hash = easyPcHex_(Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, signingInput));
  const tail = '003031300d060960864801650304020105000420' + hash;
  const pad = k * 2 - 4 - tail.length;
  if (pad < 16) return false;
  return em === '0001' + 'f'.repeat(pad) + tail;
}

function easyPcB64Raw_(s) {
  let t = String(s).replace(/-/g, '+').replace(/_/g, '/');
  while (t.length % 4) t += '=';
  return Utilities.base64Decode(t); // signed bytes, as Apps Script gives them
}
function easyPcB64Bytes_(s) {
  return easyPcB64Raw_(s).map(function (v) { return v & 255; });
}
function easyPcB64Text_(s) {
  return Utilities.newBlob(easyPcB64Raw_(s)).getDataAsString();
}
function easyPcBig_(bytes) {
  let h = '';
  for (let i = 0; i < bytes.length; i++) h += (bytes[i] < 16 ? '0' : '') + bytes[i].toString(16);
  return BigInt('0x' + (h || '0'));
}
function easyPcHex_(bytes) {
  let h = '';
  for (let i = 0; i < bytes.length; i++) { const v = bytes[i] & 255; h += (v < 16 ? '0' : '') + v.toString(16); }
  return h;
}
