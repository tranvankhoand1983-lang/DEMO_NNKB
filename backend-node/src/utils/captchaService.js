const crypto = require('crypto');

// Cơ chế CAPTCHA xác minh trực tiếp tại Backend (single-use, TTL 5 phút, SVG challenge)
const CAPTCHA_TTL_MS = 5 * 60 * 1000;
const FAILURE_WINDOW_MS = 15 * 60 * 1000;
const CAPTCHA_FAILURE_THRESHOLD = 3; // Sau 3 lần đăng nhập thất bại mới yêu cầu CAPTCHA
const MAX_CHALLENGES = 5000;

const challenges = new Map(); // captchaId -> { answerHash, expiresAt, used }
const loginFailures = new Map(); // key (ip or email) -> { count, firstAttemptAt, lastAttemptAt }

const ALPHABET = '23456789ABCDEFGHJKLMNPQRSTUVWXYZ';

const hashAnswer = (val) =>
  crypto.createHash('sha256').update(String(val || '').trim().toUpperCase()).digest('hex');

const pruneExpired = () => {
  const now = Date.now();
  for (const [k, v] of challenges.entries()) {
    if (v.expiresAt <= now || v.used) challenges.delete(k);
  }
  for (const [k, v] of loginFailures.entries()) {
    if (now - v.lastAttemptAt > FAILURE_WINDOW_MS) loginFailures.delete(k);
  }
};

const renderCaptchaSvg = (code) => {
  const width = 170;
  const height = 52;
  const colors = ['#1c1b19', '#8b6914', '#2c3e50', '#7b241c', '#1e5631'];
  const chars = code.split('').map((ch, idx) => {
    const x = 18 + idx * 29 + crypto.randomInt(-3, 4);
    const y = 34 + crypto.randomInt(-5, 6);
    const rot = crypto.randomInt(-22, 23);
    const fill = colors[crypto.randomInt(colors.length)];
    return `<text x="${x}" y="${y}" fill="${fill}" font-size="26" font-weight="700" font-family="Georgia,monospace" transform="rotate(${rot} ${x} ${y})">${ch}</text>`;
  });

  const lines = [];
  for (let i = 0; i < 6; i++) {
    const x1 = crypto.randomInt(0, width);
    const y1 = crypto.randomInt(0, height);
    const x2 = crypto.randomInt(0, width);
    const y2 = crypto.randomInt(0, height);
    lines.push(`<line x1="${x1}" y1="${y1}" x2="${x2}" y2="${y2}" stroke="#c9a96e" stroke-opacity="0.45" stroke-width="1.3"/>`);
  }

  const dots = [];
  for (let i = 0; i < 24; i++) {
    dots.push(`<circle cx="${crypto.randomInt(0, width)}" cy="${crypto.randomInt(0, height)}" r="1.2" fill="#999" opacity="0.5"/>`);
  }

  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}"><rect width="100%" height="100%" rx="6" fill="#faf7f2" stroke="#e4dacb"/>${lines.join('')}${dots.join('')}${chars.join('')}</svg>`;
  return `data:image/svg+xml;base64,${Buffer.from(svg, 'utf8').toString('base64')}`;
};

const generateChallenge = () => {
  pruneExpired();
  if (challenges.size >= MAX_CHALLENGES) {
    const oldestKey = challenges.keys().next().value;
    if (oldestKey) challenges.delete(oldestKey);
  }

  let code = '';
  for (let i = 0; i < 5; i++) {
    code += ALPHABET[crypto.randomInt(ALPHABET.length)];
  }
  const captchaId = crypto.randomUUID();
  challenges.set(captchaId, {
    answerHash: hashAnswer(code),
    expiresAt: Date.now() + CAPTCHA_TTL_MS,
    used: false
  });

  return {
    captchaId,
    imageDataUrl: renderCaptchaSvg(code),
    expiresInSeconds: Math.floor(CAPTCHA_TTL_MS / 1000)
  };
};

const verifyChallenge = (captchaId, answer) => {
  pruneExpired();
  if (typeof captchaId !== 'string' || typeof answer !== 'string' || !captchaId.trim() || !answer.trim()) {
    return { valid: false, reason: 'Vui lòng nhập đầy đủ mã xác minh CAPTCHA.' };
  }
  const rec = challenges.get(captchaId.trim());
  if (!rec) {
    return { valid: false, reason: 'Mã CAPTCHA không hợp lệ hoặc đã hết hạn. Vui lòng lấy mã mới.' };
  }
  // Single-use: tiêu hủy ngay sau 1 lần kiểm tra để chống replay
  challenges.delete(captchaId.trim());

  if (rec.used || rec.expiresAt <= Date.now()) {
    return { valid: false, reason: 'Mã CAPTCHA đã hết hạn hoặc đã được sử dụng.' };
  }

  const providedHash = hashAnswer(answer);
  const a = Buffer.from(rec.answerHash, 'utf8');
  const b = Buffer.from(providedHash, 'utf8');
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
    return { valid: false, reason: 'Mã xác minh CAPTCHA không chính xác.' };
  }
  return { valid: true, reason: '' };
};

const getFailureKeys = (ip, email) => {
  const keys = [];
  if (ip) keys.push(`ip:${String(ip).trim()}`);
  if (email) keys.push(`email:${String(email).trim().toLowerCase()}`);
  return keys;
};

const recordLoginFailure = (ip, email) => {
  pruneExpired();
  const now = Date.now();
  let maxCount = 0;
  for (const key of getFailureKeys(ip, email)) {
    const cur = loginFailures.get(key);
    const next = cur && now - cur.firstAttemptAt <= FAILURE_WINDOW_MS
      ? { count: cur.count + 1, firstAttemptAt: cur.firstAttemptAt, lastAttemptAt: now }
      : { count: 1, firstAttemptAt: now, lastAttemptAt: now };
    loginFailures.set(key, next);
    if (next.count > maxCount) maxCount = next.count;
  }
  return maxCount;
};

const isCaptchaRequired = (ip, email) => {
  pruneExpired();
  const now = Date.now();
  for (const key of getFailureKeys(ip, email)) {
    const cur = loginFailures.get(key);
    if (cur && now - cur.firstAttemptAt <= FAILURE_WINDOW_MS && cur.count >= CAPTCHA_FAILURE_THRESHOLD) {
      return true;
    }
  }
  return false;
};

const clearLoginFailures = (ip, email) => {
  for (const key of getFailureKeys(ip, email)) {
    loginFailures.delete(key);
  }
};

// Helper kiểm thử nội bộ (chỉ dùng cho unit test, không lộ qua API)
const _getFailureCount = (ip, email) => {
  let max = 0;
  for (const key of getFailureKeys(ip, email)) {
    const cur = loginFailures.get(key);
    if (cur && cur.count > max) max = cur.count;
  }
  return max;
};

module.exports = {
  CAPTCHA_FAILURE_THRESHOLD,
  generateChallenge,
  verifyChallenge,
  recordLoginFailure,
  isCaptchaRequired,
  clearLoginFailures,
  _getFailureCount
};
