import crypto from 'crypto';

const COOKIE_NAME = 'bookly_session';
const DEFAULT_TTL_SECONDS = 8 * 60 * 60; // 8 hours max session token lifetime

function getJwtSecret() {
  if (process.env.JWT_SECRET && process.env.JWT_SECRET.length >= 16) {
    return process.env.JWT_SECRET;
  }
  // Deterministic fallback derived from server-only MongoDB URI so Vercel works zero-config
  const seed =
    process.env.MONGODB_URI ||
    process.env.STORAGE_URL ||
    process.env.STORAGE_MONGODB_URI ||
    'bookly-local-dev-secret-change-in-prod';
  return crypto.createHash('sha256').update(`bookly-jwt-v1::${seed}`).digest('hex');
}

function base64UrlEncode(input) {
  const buf = Buffer.isBuffer(input) ? input : Buffer.from(String(input), 'utf8');
  return buf.toString('base64').replace(/=/g, '').replace(/\+/g, '-').replace(/\//g, '_');
}

function base64UrlDecode(str) {
  const padded = String(str).replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((str.length + 3) % 4);
  return Buffer.from(padded, 'base64').toString('utf8');
}

export function signJwt(payload, expiresInSeconds = DEFAULT_TTL_SECONDS) {
  const nowSec = Math.floor(Date.now() / 1000);
  const header = base64UrlEncode(JSON.stringify({ alg: 'HS256', typ: 'JWT' }));
  const body = base64UrlEncode(
    JSON.stringify({
      ...payload,
      iat: nowSec,
      exp: nowSec + expiresInSeconds
    })
  );
  const sig = crypto
    .createHmac('sha256', getJwtSecret())
    .update(`${header}.${body}`)
    .digest();
  return `${header}.${body}.${base64UrlEncode(sig)}`;
}

export function verifyJwt(token) {
  if (!token || typeof token !== 'string') return null;
  const parts = token.split('.');
  if (parts.length !== 3) return null;
  const [header, body, sig] = parts;
  const expectedSig = base64UrlEncode(
    crypto.createHmac('sha256', getJwtSecret()).update(`${header}.${body}`).digest()
  );
  const sigBuf = Buffer.from(sig);
  const expBuf = Buffer.from(expectedSig);
  if (sigBuf.length !== expBuf.length || !crypto.timingSafeEqual(sigBuf, expBuf)) {
    return null;
  }
  try {
    const claims = JSON.parse(base64UrlDecode(body));
    const nowSec = Math.floor(Date.now() / 1000);
    if (!claims.exp || nowSec >= claims.exp) return null;
    return claims;
  } catch {
    return null;
  }
}

export function parseCookies(cookieHeader = '') {
  const map = {};
  String(cookieHeader || '')
    .split(';')
    .forEach((pair) => {
      const idx = pair.indexOf('=');
      if (idx === -1) return;
      const k = pair.slice(0, idx).trim();
      const v = pair.slice(idx + 1).trim();
      if (k) map[k] = decodeURIComponent(v);
    });
  return map;
}

export function extractToken(req) {
  const authHeader = req.headers?.authorization || req.headers?.Authorization || '';
  if (String(authHeader).startsWith('Bearer ')) {
    return String(authHeader).slice(7).trim();
  }
  const cookies = parseCookies(req.headers?.cookie || '');
  return cookies[COOKIE_NAME] || '';
}

export function setAuthCookie(res, token, maxAgeSec = DEFAULT_TTL_SECONDS) {
  const isProd = process.env.NODE_ENV === 'production' || Boolean(process.env.VERCEL);
  const parts = [
    `${COOKIE_NAME}=${encodeURIComponent(token)}`,
    'Path=/',
    'HttpOnly',
    'SameSite=Lax',
    `Max-Age=${maxAgeSec}`
  ];
  if (isProd) parts.push('Secure');
  res.setHeader('Set-Cookie', parts.join('; '));
}

export function clearAuthCookie(res) {
  const isProd = process.env.NODE_ENV === 'production' || Boolean(process.env.VERCEL);
  const parts = [
    `${COOKIE_NAME}=`,
    'Path=/',
    'HttpOnly',
    'SameSite=Lax',
    'Max-Age=0'
  ];
  if (isProd) parts.push('Secure');
  res.setHeader('Set-Cookie', parts.join('; '));
}

// --- Password Hashing (100% compatible with existing sha256$<salt>$<hex> hashes) ---
export function hashPasswordServer(plainPassword, existingSalt = null) {
  const salt = existingSalt || crypto.randomBytes(8).toString('hex');
  const hex = crypto
    .createHash('sha256')
    .update(`${salt}:${String(plainPassword)}`)
    .digest('hex');
  return `sha256$${salt}$${hex}`;
}

export function verifyPasswordServer(inputPlain, storedValue) {
  if (!inputPlain || !storedValue) return false;
  if (String(storedValue).startsWith('sha256$')) {
    const parts = String(storedValue).split('$');
    if (parts.length !== 3) return false;
    const expected = hashPasswordServer(inputPlain, parts[1]);
    const a = Buffer.from(expected);
    const b = Buffer.from(storedValue);
    return a.length === b.length && crypto.timingSafeEqual(a, b);
  }
  return String(inputPlain) === String(storedValue);
}

// --- RFC 6238 TOTP (Google Authenticator compatible) ---
const BASE32_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';

function base32ToBuffer(base32Str) {
  const clean = String(base32Str || '')
    .toUpperCase()
    .replace(/[^A-Z2-7]/g, '');
  let bits = '';
  for (const ch of clean) {
    const val = BASE32_ALPHABET.indexOf(ch);
    if (val >= 0) bits += val.toString(2).padStart(5, '0');
  }
  const bytes = [];
  for (let i = 0; i + 8 <= bits.length; i += 8) {
    bytes.push(parseInt(bits.slice(i, i + 8), 2));
  }
  return Buffer.from(bytes);
}

export function deriveDefaultTotpSecretServer(loginId = 'admin') {
  const clean = String(loginId).trim().toLowerCase();
  const digest = crypto.createHash('sha256').update(`bookly-2fa-secret-v1:${clean}`).digest();
  let secret = '';
  for (let i = 0; i < 16; i++) {
    secret += BASE32_ALPHABET[digest[i] % 32];
  }
  return secret;
}

export function generateTotpCodeServer(secret, timestampMs = Date.now()) {
  const key = base32ToBuffer(secret);
  const counter = Math.floor(timestampMs / 1000 / 30);
  const msg = Buffer.alloc(8);
  msg.writeUInt32BE(Math.floor(counter / 0x100000000), 0);
  msg.writeUInt32BE(counter >>> 0, 4);

  const hmac = crypto.createHmac('sha1', key).update(msg).digest();
  const offset = hmac[hmac.length - 1] & 0x0f;
  const code =
    (((hmac[offset] & 0x7f) << 24) |
      ((hmac[offset + 1] & 0xff) << 16) |
      ((hmac[offset + 2] & 0xff) << 8) |
      (hmac[offset + 3] & 0xff)) %
    1000000;
  return String(code).padStart(6, '0');
}

export function verifyTotpCodeServer(secret, inputCode, windowSteps = 1) {
  const clean = String(inputCode || '').replace(/\s+/g, '');
  if (!/^\d{6}$/.test(clean)) return false;
  const now = Date.now();
  for (let w = -windowSteps; w <= windowSteps; w++) {
    if (generateTotpCodeServer(secret, now + w * 30000) === clean) {
      return true;
    }
  }
  return false;
}

export function buildOtpAuthUriServer(loginId, secret, issuer = 'Bookly') {
  const label = encodeURIComponent(`${issuer}:${loginId}`);
  const iss = encodeURIComponent(issuer);
  return `otpauth://totp/${label}?secret=${secret}&issuer=${iss}&algorithm=SHA1&digits=6&period=30`;
}

// --- RBAC Request Guards ---
export function requireAuth(req, res) {
  const token = extractToken(req);
  const claims = verifyJwt(token);
  if (!claims || claims.purpose === '2fa_pending') {
    res.status(401).json({ ok: false, error: 'Unauthorized. Please sign in.' });
    return null;
  }
  return claims;
}

export function requireAdmin(req, res, permKey = null) {
  const claims = requireAuth(req, res);
  if (!claims) return null;
  if (claims.SubCompanyID !== 'ADMIN') {
    res.status(403).json({ ok: false, error: 'Forbidden. Admin access required.' });
    return null;
  }
  const isMaster = claims.Role === 'Master Admin' || claims.AccountType === 'Master Admin';
  if (permKey && !isMaster && !claims.Permissions?.[permKey]) {
    res.status(403).json({ ok: false, error: `Forbidden. Missing "${permKey}" permission.` });
    return null;
  }
  return claims;
}

export function requireMasterAdmin(req, res) {
  const claims = requireAdmin(req, res);
  if (!claims) return null;
  if (claims.Role !== 'Master Admin' && claims.AccountType !== 'Master Admin') {
    res.status(403).json({ ok: false, error: 'Forbidden. Master Admin access required.' });
    return null;
  }
  return claims;
}

// --- Live DB-backed RBAC Guards with 30s in-memory TTL cache (0ms on warm hits) ---
const AUTH_CACHE_TTL_MS = 30 * 1000;
const authStatusCache = new Map();

export function invalidateAuthCache(key = '') {
  if (!key) {
    authStatusCache.clear();
    return;
  }
  authStatusCache.delete(String(key).toLowerCase());
}

export async function requireLiveAuth(db, req, res) {
  const claims = requireAuth(req, res);
  if (!claims) return null;

  const nowMs = Date.now();

  if (claims.SubCompanyID === 'ADMIN') {
    const cacheKey = `adm:${String(claims.LoginID || '').toLowerCase()}`;
    const cached = authStatusCache.get(cacheKey);
    let adm = cached && nowMs - cached.ts < AUTH_CACHE_TTL_MS ? cached.val : null;

    if (!adm) {
      adm = await db
        .collection('admin_users')
        .findOne(
          { LoginID: claims.LoginID },
          { projection: { AccountStatus: 1, Role: 1, Permissions: 1, FullName: 1, Email: 1, Phone: 1 } }
        );
      if (adm) {
        authStatusCache.set(cacheKey, { val: adm, ts: nowMs });
      }
    }

    if (!adm || adm.AccountStatus === 'Disable') {
      authStatusCache.delete(cacheKey);
      clearAuthCookie(res);
      res.status(401).json({ ok: false, error: 'Account disabled or no longer active.' });
      return null;
    }
    return {
      ...claims,
      Role: adm.Role || claims.Role,
      AccountType: adm.Role === 'Master Admin' ? 'Master Admin' : 'Admin',
      Permissions: adm.Permissions || claims.Permissions || {},
      FullName: adm.FullName || claims.FullName,
      Email: adm.Email ?? claims.Email,
      Phone: adm.Phone ?? claims.Phone
    };
  }

  const cacheKey = `sub:${String(claims.SubCompanyID || '').toLowerCase()}`;
  const cached = authStatusCache.get(cacheKey);
  let ag = cached && nowMs - cached.ts < AUTH_CACHE_TTL_MS ? cached.val : null;

  if (!ag) {
    ag = await db
      .collection('sub_agents')
      .findOne(
        { SubCompanyID: claims.SubCompanyID },
        { projection: { AccountStatus: 1, CompanyName: 1, Users: 1 } }
      );
    if (ag) {
      authStatusCache.set(cacheKey, { val: ag, ts: nowMs });
    }
  }

  if (!ag || ag.AccountStatus === 'Disable') {
    authStatusCache.delete(cacheKey);
    clearAuthCookie(res);
    res.status(401).json({ ok: false, error: 'Partner agency account is disabled.' });
    return null;
  }
  const subUser = (ag.Users || []).find(
    (u) => u.LoginID && u.LoginID.toLowerCase() === String(claims.LoginID).toLowerCase()
  );
  if (subUser && subUser.AccountStatus === 'Disable') {
    clearAuthCookie(res);
    res.status(401).json({ ok: false, error: 'User account is disabled.' });
    return null;
  }
  return { ...claims, SubCompanyName: ag.CompanyName || claims.SubCompanyName };
}

export async function requireLiveAdmin(db, req, res, permKey = null) {
  const actor = await requireLiveAuth(db, req, res);
  if (!actor) return null;
  if (actor.SubCompanyID !== 'ADMIN') {
    res.status(403).json({ ok: false, error: 'Forbidden. Admin access required.' });
    return null;
  }
  const isMaster = actor.Role === 'Master Admin' || actor.AccountType === 'Master Admin';
  if (permKey && !isMaster && !actor.Permissions?.[permKey]) {
    res.status(403).json({ ok: false, error: `Forbidden. Missing "${permKey}" permission.` });
    return null;
  }
  return actor;
}

export async function requireLiveMasterAdmin(db, req, res) {
  const actor = await requireLiveAdmin(db, req, res);
  if (!actor) return null;
  if (actor.Role !== 'Master Admin' && actor.AccountType !== 'Master Admin') {
    res.status(403).json({ ok: false, error: 'Forbidden. Master Admin access required.' });
    return null;
  }
  return actor;
}
