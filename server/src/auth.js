import crypto from 'node:crypto';
import { getSettings, saveSettings } from './store.js';

const COOKIE_NAME = 'comfystudio_session';
const SESSION_TTL_MS = 1000 * 60 * 60 * 24 * 14; // 14 days

function hashPassword(password, salt) {
  return crypto.scryptSync(password, salt, 64).toString('hex');
}

export function isAuthEnabled() {
  if (process.env.APP_PASSWORD && process.env.APP_PASSWORD.trim().length > 0) {
    return true;
  }
  const settings = getSettings();
  return Boolean(settings.passwordHash && settings.passwordSalt);
}

export function isEnvPasswordLocked() {
  return Boolean(process.env.APP_PASSWORD && process.env.APP_PASSWORD.trim().length > 0);
}

let failedLogins = 0;
let lockedUntil = 0;

/** 連錯 5 次鎖 60 秒。shortcut: 全域計數（Tunnel 後面看不到真實 IP），改成多人使用時要依使用者分開 */
export function tryLogin(input) {
  if (Date.now() < lockedUntil) return 'locked';
  if (verifyPassword(input)) {
    failedLogins = 0;
    return 'ok';
  }
  if (++failedLogins >= 5) {
    failedLogins = 0;
    lockedUntil = Date.now() + 60_000;
  }
  return 'wrong';
}

export function verifyPassword(input) {
  if (!input || typeof input !== 'string') return false;
  const envPass = process.env.APP_PASSWORD?.trim();
  if (envPass) {
    const a = Buffer.from(input);
    const b = Buffer.from(envPass);
    if (a.length !== b.length) return false;
    return crypto.timingSafeEqual(a, b);
  }
  const settings = getSettings();
  if (!settings.passwordHash || !settings.passwordSalt) return true;
  const computed = hashPassword(input, settings.passwordSalt);
  const a = Buffer.from(computed, 'hex');
  const b = Buffer.from(settings.passwordHash, 'hex');
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

export function setAppPassword(newPassword) {
  if (isEnvPasswordLocked()) {
    throw new Error('密碼已由環境變數 APP_PASSWORD 鎖定，請直接修改環境變數。');
  }
  if (!newPassword || newPassword.trim().length === 0) {
    saveSettings({ passwordHash: null, passwordSalt: null });
    return { enabled: false };
  }
  const salt = crypto.randomBytes(16).toString('hex');
  const passwordHash = hashPassword(newPassword.trim(), salt);
  // 換掉簽章密鑰，讓舊密碼登入過的裝置全部失效
  saveSettings({ passwordHash, passwordSalt: salt, sessionSecret: crypto.randomBytes(32).toString('hex') });
  return { enabled: true };
}

// 納入環境變數密碼，更換 APP_PASSWORD 後舊登入也會失效
const sessionKey = () => getSettings().sessionSecret + (process.env.APP_PASSWORD?.trim() || '');

export function createSessionToken() {
  const expiresAt = Date.now() + SESSION_TTL_MS;
  const payload = `v1.${expiresAt}`;
  const sig = crypto.createHmac('sha256', sessionKey()).update(payload).digest('hex');
  return `${payload}.${sig}`;
}

export function verifySessionToken(token) {
  if (!token || typeof token !== 'string') return false;
  const parts = token.split('.');
  if (parts.length !== 3) return false;
  const [ver, expStr, sig] = parts;
  if (ver !== 'v1') return false;
  const exp = Number(expStr);
  if (!Number.isFinite(exp) || exp < Date.now()) return false;
  const expected = crypto
    .createHmac('sha256', sessionKey())
    .update(`${ver}.${expStr}`)
    .digest('hex');
  const a = Buffer.from(sig, 'hex');
  const b = Buffer.from(expected, 'hex');
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

export function parseCookies(cookieHeader = '') {
  const out = {};
  for (const part of cookieHeader.split(';')) {
    const idx = part.indexOf('=');
    if (idx === -1) continue;
    const key = part.slice(0, idx).trim();
    const val = part.slice(idx + 1).trim();
    // session token 只含英數與句點，不需解碼；decodeURIComponent 遇到壞的 % 會丟例外
    if (key) out[key] = val;
  }
  return out;
}

export function isRequestAuthenticated(req) {
  if (!isAuthEnabled()) return true;
  const token = req.cookies?.[COOKIE_NAME] || parseCookies(req.headers.cookie)?.[COOKIE_NAME];
  return verifySessionToken(token);
}

export function setSessionCookie(res, token) {
  res.cookie(COOKIE_NAME, token, {
    httpOnly: true,
    sameSite: 'lax',
    secure: process.env.COOKIE_SECURE === 'true',
    maxAge: SESSION_TTL_MS,
    path: '/',
  });
}

export function clearSessionCookie(res) {
  res.clearCookie(COOKIE_NAME, { path: '/' });
}

export function requireAuth(req, res, next) {
  if (isRequestAuthenticated(req)) {
    return next();
  }
  return res.status(401).json({ error: '需要登入存取密碼', code: 'AUTH_REQUIRED' });
}
