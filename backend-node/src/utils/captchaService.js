const crypto = require('crypto');
const zlib = require('zlib');

// Cơ chế CAPTCHA ảnh PNG xác minh trực tiếp tại Backend:
// - 5 ký tự ngẫu nhiên (crypto.randomInt), KHÔNG chứa ký tự plaintext trong HTML/SVG/API
// - Gắn chặt với phiên trình duyệt (sessionHash qua cookie HttpOnly)
// - Chỉ dùng 1 lần (single-use), tự thu hồi mã cũ khi làm mới (refresh), hết hạn sau 5 phút
// - Chống lạm dụng xác thực CAPTCHA liên tiếp (theo dõi ngưỡng thất bại để chặn Bot tạm thời)
const CAPTCHA_LENGTH = 5;
const CAPTCHA_TTL_MS = 5 * 60 * 1000; // 5 phút
const FAILURE_WINDOW_MS = 15 * 60 * 1000;
const CAPTCHA_FAILURE_THRESHOLD = 3; // Giữ export tương thích ngược
const MAX_CHALLENGES = 5000;

// Chống bot spam gửi mã CAPTCHA sai/thiếu liên tục theo IP
const CAPTCHA_VERIFY_WINDOW_MS = 5 * 60 * 1000; // Cửa sổ 5 phút
const CAPTCHA_VERIFY_MAX_FAILURES = 10; // Quá 10 lần sai/thiếu CAPTCHA trong 5 phút -> tạm chặn 2 phút
const CAPTCHA_VERIFY_COOLDOWN_MS = 2 * 60 * 1000; // 2 phút

const challenges = new Map(); // captchaId -> { answerHash, sessionHash, createdAt, expiresAt, used }
const retiredChallenges = new Map(); // captchaId -> { reason: 'used'|'revoked'|'expired', retiredAt, expiresAt }
const sessionActiveCaptcha = new Map(); // sessionHash -> captchaId (mỗi phiên chỉ có 1 mã hiệu lực)
const loginFailures = new Map(); // key (ip or email) -> { count, firstAttemptAt, lastAttemptAt }
const captchaVerifyFailures = new Map(); // ip -> { count, firstAttemptAt, blockedUntil }

// 32 ký tự rõ ràng, loại bỏ các ký tự dễ nhầm lẫn (0, O, 1, I, L)
const ALPHABET = '23456789ABCDEFGHJKLMNPQRSTUVWXYZ';
const VALID_ANSWER_REGEX = new RegExp(`^[${ALPHABET}]{${CAPTCHA_LENGTH}}$`);
const ALLOWED_INPUT_REGEX = /^[A-Z0-9]{5}$/;

// Bảng font bitmap 7x9 rõ nét cho từng ký tự trong ALPHABET (vẽ ra ảnh PNG nhiễu sóng)
const GLYPHS = {
  '2': ['0111110', '1100011', '0000011', '0000110', '0001100', '0011000', '0110000', '1100000', '1111111'],
  '3': ['0111110', '1100011', '0000011', '0011110', '0000011', '0000011', '0000011', '1100011', '0111110'],
  '4': ['0000110', '0001110', '0011110', '0110110', '1100110', '1111111', '0000110', '0000110', '0000110'],
  '5': ['1111111', '1100000', '1100000', '1111110', '0000011', '0000011', '0000011', '1100011', '0111110'],
  '6': ['0011110', '0110000', '1100000', '1111110', '1100011', '1100011', '1100011', '1100011', '0111110'],
  '7': ['1111111', '1100011', '0000011', '0000110', '0001100', '0011000', '0011000', '0011000', '0011000'],
  '8': ['0111110', '1100011', '1100011', '0111110', '1100011', '1100011', '1100011', '1100011', '0111110'],
  '9': ['0111110', '1100011', '1100011', '1100011', '0111111', '0000011', '0000011', '0000110', '0111100'],
  'A': ['0011100', '0110110', '1100011', '1100011', '1111111', '1100011', '1100011', '1100011', '1100011'],
  'B': ['1111110', '1100011', '1100011', '1111110', '1100011', '1100011', '1100011', '1100011', '1111110'],
  'C': ['0111110', '1100011', '1100000', '1100000', '1100000', '1100000', '1100000', '1100011', '0111110'],
  'D': ['1111100', '1100110', '1100011', '1100011', '1100011', '1100011', '1100011', '1100110', '1111100'],
  'E': ['1111111', '1100000', '1100000', '1111110', '1100000', '1100000', '1100000', '1100000', '1111111'],
  'F': ['1111111', '1100000', '1100000', '1111110', '1100000', '1100000', '1100000', '1100000', '1100000'],
  'G': ['0111110', '1100011', '1100000', '1100000', '1101111', '1100011', '1100011', '1100011', '0111110'],
  'H': ['1100011', '1100011', '1100011', '1111111', '1100011', '1100011', '1100011', '1100011', '1100011'],
  'J': ['0011111', '0000110', '0000110', '0000110', '0000110', '0000110', '1100110', '1100110', '0111100'],
  'K': ['1100011', '1100110', '1101100', '1111000', '1111000', '1101100', '1100110', '1100011', '1100011'],
  'M': ['1100011', '1110111', '1111111', '1101011', '1100011', '1100011', '1100011', '1100011', '1100011'],
  'N': ['1100011', '1110011', '1111011', '1111111', '1101111', '1100111', '1100011', '1100011', '1100011'],
  'P': ['1111110', '1100011', '1100011', '1100011', '1111110', '1100000', '1100000', '1100000', '1100000'],
  'Q': ['0111110', '1100011', '1100011', '1100011', '1100011', '1101011', '1100110', '0111101', '0000011'],
  'R': ['1111110', '1100011', '1100011', '1100011', '1111110', '1101100', '1100110', '1100011', '1100011'],
  'S': ['0111110', '1100011', '1100000', '0111100', '0001110', '0000011', '0000011', '1100011', '0111110'],
  'T': ['1111111', '0001100', '0001100', '0001100', '0001100', '0001100', '0001100', '0001100', '0001100'],
  'U': ['1100011', '1100011', '1100011', '1100011', '1100011', '1100011', '1100011', '1100011', '0111110'],
  'V': ['1100011', '1100011', '1100011', '1100011', '1100011', '0110110', '0110110', '0011100', '0001000'],
  'W': ['1100011', '1100011', '1100011', '1100011', '1101011', '1101011', '1111111', '1110111', '1100011'],
  'X': ['1100011', '1100011', '0110110', '0011100', '0011100', '0011100', '0110110', '1100011', '1100011'],
  'Y': ['1100011', '1100011', '0110110', '0011100', '0011100', '0011100', '0011100', '0011100', '0011100'],
  'Z': ['1111111', '0000011', '0000110', '0001100', '0011000', '0110000', '1100000', '1100000', '1111111']
};

// Bảng tra CRC32 chuẩn cho định dạng ảnh PNG (RFC 2083)
const CRC32_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) {
      c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
    }
    table[n] = c >>> 0;
  }
  return table;
})();

const crc32 = (buf) => {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c = CRC32_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
};

const pngChunk = (type, data) => {
  const typeBuf = Buffer.from(type, 'ascii');
  const lenBuf = Buffer.alloc(4);
  lenBuf.writeUInt32BE(data.length, 0);
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0);
  return Buffer.concat([lenBuf, typeBuf, data, crcBuf]);
};

const encodeRgbPng = (width, height, rgbBuffer) => {
  const stride = width * 3;
  const raw = Buffer.alloc((stride + 1) * height);
  for (let y = 0; y < height; y++) {
    raw[y * (stride + 1)] = 0; // Filter type 0 (None)
    rgbBuffer.copy(raw, y * (stride + 1) + 1, y * stride, (y + 1) * stride);
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // Bit depth 8
  ihdr[9] = 2; // Color type 2 (Truecolor RGB)
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  const sig = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  const compressed = zlib.deflateSync(raw, { level: 6 });
  return Buffer.concat([
    sig,
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', compressed),
    pngChunk('IEND', Buffer.alloc(0))
  ]);
};

// Vẽ ảnh PNG raster hoàn chỉnh: KHÔNG chứa thẻ <text> hay chuỗi đáp án nào trong dữ liệu trả về
const renderCaptchaPng = (code) => {
  const width = 180;
  const height = 56;
  const bg = [250, 247, 242]; // #faf7f2
  const border = [228, 218, 203]; // #e4dacb
  const palette = [
    [28, 27, 25],   // Charcoal #1c1b19
    [122, 86, 16],  // Deep Gold #7a5610
    [30, 58, 95],   // Navy #1e3a5f
    [107, 29, 29],  // Burgundy #6b1d1d
    [29, 77, 46]    // Forest #1d4d2e
  ];

  // 1. Vẽ nền trước khi biến dạng sóng
  const src = Buffer.alloc(width * height * 3);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const idx = (y * width + x) * 3;
      const shade = ((x * 7 + y * 13) % 5) - 2;
      src[idx] = Math.min(255, Math.max(0, bg[0] + shade));
      src[idx + 1] = Math.min(255, Math.max(0, bg[1] + shade));
      src[idx + 2] = Math.min(255, Math.max(0, bg[2] + shade));
    }
  }

  const blendPixel = (buf, x, y, color, alpha) => {
    const ix = Math.round(x);
    const iy = Math.round(y);
    if (ix < 1 || ix >= width - 1 || iy < 1 || iy >= height - 1) return;
    const idx = (iy * width + ix) * 3;
    const inv = 1 - alpha;
    buf[idx] = Math.round(buf[idx] * inv + color[0] * alpha);
    buf[idx + 1] = Math.round(buf[idx + 1] * inv + color[1] * alpha);
    buf[idx + 2] = Math.round(buf[idx + 2] * inv + color[2] * alpha);
  };

  // 2. Đường nhiễu nền nhẹ phía sau chữ
  for (let i = 0; i < 4; i++) {
    const x1 = crypto.randomInt(2, 40);
    const y1 = crypto.randomInt(4, height - 4);
    const x2 = crypto.randomInt(width - 40, width - 2);
    const y2 = crypto.randomInt(4, height - 4);
    const steps = 160;
    const lineCol = [201, 169, 110]; // Gold subtle
    for (let s = 0; s <= steps; s++) {
      const t = s / steps;
      const lx = x1 + (x2 - x1) * t;
      const ly = y1 + (y2 - y1) * t + Math.sin(t * Math.PI * 2) * 4;
      blendPixel(src, lx, ly, lineCol, 0.45);
      blendPixel(src, lx, ly + 1, lineCol, 0.25);
    }
  }

  // 3. Vẽ từng ký tự có xoay góc, tỉ lệ và độ lệch ngẫu nhiên (dùng inverse mapping để nét mượt, không rỗ)
  const chars = String(code).split('');
  const cellW = 32;
  const startX = 24;
  for (let i = 0; i < chars.length; i++) {
    const glyph = GLYPHS[chars[i]];
    if (!glyph) continue;
    const color = palette[crypto.randomInt(palette.length)];
    const cx = startX + i * cellW + crypto.randomInt(-2, 3);
    const cy = Math.floor(height / 2) + crypto.randomInt(-4, 5);
    const angle = (crypto.randomInt(-15, 16) * Math.PI) / 180;
    const scaleX = 2.8 + crypto.randomInt(0, 5) * 0.1; // 2.8 - 3.2
    const scaleY = 3.0 + crypto.randomInt(0, 5) * 0.1; // 3.0 - 3.4
    const cosA = Math.cos(-angle);
    const sinA = Math.sin(-angle);

    const halfW = Math.ceil((7 * scaleX) / 2) + 4;
    const halfH = Math.ceil((9 * scaleY) / 2) + 4;

    for (let dy = -halfH; dy <= halfH; dy++) {
      for (let dx = -halfW; dx <= halfW; dx++) {
        const rx = dx * cosA - dy * sinA;
        const ry = dx * sinA + dy * cosA;
        const gx = Math.floor(rx / scaleX + 3.5);
        const gy = Math.floor(ry / scaleY + 4.5);
        if (gy >= 0 && gy < 9 && gx >= 0 && gx < 7 && glyph[gy][gx] === '1') {
          blendPixel(src, cx + dx, cy + dy, color, 0.96);
        }
      }
    }
  }

  // 4. Biến dạng sóng sin nhẹ trên toàn ảnh (chống nhận dạng mẫu thẳng, vẫn cực dễ đọc với người thật)
  const out = Buffer.alloc(width * height * 3);
  const ampY = 1.4 + crypto.randomInt(0, 9) * 0.1; // 1.4 - 2.2 px
  const freqY = 0.055 + crypto.randomInt(0, 5) * 0.005;
  const phaseY = crypto.randomInt(0, 628) / 100;
  const ampX = 0.8 + crypto.randomInt(0, 6) * 0.1;
  const freqX = 0.08 + crypto.randomInt(0, 4) * 0.01;
  const phaseX = crypto.randomInt(0, 628) / 100;

  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const dstIdx = (y * width + x) * 3;
      if (x === 0 || y === 0 || x === width - 1 || y === height - 1) {
        out[dstIdx] = border[0];
        out[dstIdx + 1] = border[1];
        out[dstIdx + 2] = border[2];
        continue;
      }
      const sx = Math.min(width - 2, Math.max(1, Math.round(x + Math.sin(y * freqX + phaseX) * ampX)));
      const sy = Math.min(height - 2, Math.max(1, Math.round(y + Math.sin(x * freqY + phaseY) * ampY)));
      const srcIdx = (sy * width + sx) * 3;
      out[dstIdx] = src[srcIdx];
      out[dstIdx + 1] = src[srcIdx + 1];
      out[dstIdx + 2] = src[srcIdx + 2];
    }
  }

  // 5. Thêm 2 đường cong mảnh cắt ngang và hạt nhiễu nhẹ phía trên
  for (let i = 0; i < 2; i++) {
    const yStart = crypto.randomInt(12, height - 12);
    const yAmp = crypto.randomInt(5, 11);
    const phase = crypto.randomInt(0, 628) / 100;
    const col = palette[crypto.randomInt(palette.length)];
    for (let x = 4; x < width - 4; x++) {
      const y = yStart + Math.sin(x * 0.045 + phase) * yAmp;
      blendPixel(out, x, y, col, 0.35);
    }
  }

  for (let i = 0; i < 95; i++) {
    const nx = crypto.randomInt(2, width - 2);
    const ny = crypto.randomInt(2, height - 2);
    const col = i % 2 === 0 ? [160, 145, 125] : [110, 105, 100];
    blendPixel(out, nx, ny, col, 0.45);
  }

  const pngBuffer = encodeRgbPng(width, height, out);
  return `data:image/png;base64,${pngBuffer.toString('base64')}`;
};

const hashAnswer = (val) =>
  crypto.createHash('sha256').update(String(val || '').trim().toUpperCase()).digest('hex');

const hashSession = (sid) =>
  crypto.createHash('sha256').update(String(sid || '').trim()).digest('hex');

const safeEqualHex = (hexA, hexB) => {
  if (typeof hexA !== 'string' || typeof hexB !== 'string' || !hexA || !hexB) return false;
  const a = Buffer.from(hexA, 'utf8');
  const b = Buffer.from(hexB, 'utf8');
  return a.length === b.length && crypto.timingSafeEqual(a, b);
};

const pruneExpired = () => {
  const now = Date.now();
  for (const [k, v] of challenges.entries()) {
    if (v.expiresAt <= now || v.used) {
      challenges.delete(k);
      if (v.sessionHash && sessionActiveCaptcha.get(v.sessionHash) === k) {
        sessionActiveCaptcha.delete(v.sessionHash);
      }
      if (!v.used && v.expiresAt <= now && !retiredChallenges.has(k)) {
        retiredChallenges.set(k, { reason: 'expired', retiredAt: now, expiresAt: now + CAPTCHA_TTL_MS });
      }
    }
  }
  for (const [k, v] of retiredChallenges.entries()) {
    if (v.expiresAt <= now) retiredChallenges.delete(k);
  }
  for (const [k, v] of loginFailures.entries()) {
    if (now - v.lastAttemptAt > FAILURE_WINDOW_MS) loginFailures.delete(k);
  }
  for (const [k, v] of captchaVerifyFailures.entries()) {
    const expiredWindow = now - v.firstAttemptAt > CAPTCHA_VERIFY_WINDOW_MS;
    const expiredBlock = !v.blockedUntil || v.blockedUntil <= now;
    if (expiredWindow && expiredBlock) captchaVerifyFailures.delete(k);
  }
};

// Kiểm tra xem IP có đang bị tạm chặn do spam xác thực CAPTCHA sai/thiếu liên tiếp không
const getCaptchaVerifyThrottle = (ip) => {
  pruneExpired();
  const key = String(ip || '').trim();
  if (!key) return { blocked: false, retryAfterSeconds: 0, failures: 0 };
  const rec = captchaVerifyFailures.get(key);
  if (!rec) return { blocked: false, retryAfterSeconds: 0, failures: 0 };
  const now = Date.now();
  if (rec.blockedUntil && rec.blockedUntil > now) {
    return {
      blocked: true,
      retryAfterSeconds: Math.max(1, Math.ceil((rec.blockedUntil - now) / 1000)),
      failures: rec.count
    };
  }
  return { blocked: false, retryAfterSeconds: 0, failures: rec.count };
};

const recordCaptchaVerifyFailure = (ip) => {
  pruneExpired();
  const key = String(ip || '').trim();
  if (!key) return { blocked: false, count: 0, retryAfterSeconds: 0 };
  const now = Date.now();
  const cur = captchaVerifyFailures.get(key);
  const inWindow = cur && now - cur.firstAttemptAt <= CAPTCHA_VERIFY_WINDOW_MS;
  const nextCount = inWindow ? cur.count + 1 : 1;
  const firstAttemptAt = inWindow ? cur.firstAttemptAt : now;
  const shouldBlock = nextCount >= CAPTCHA_VERIFY_MAX_FAILURES;
  const blockedUntil = shouldBlock ? now + CAPTCHA_VERIFY_COOLDOWN_MS : (cur?.blockedUntil && cur.blockedUntil > now ? cur.blockedUntil : 0);

  captchaVerifyFailures.set(key, {
    count: nextCount,
    firstAttemptAt,
    blockedUntil
  });

  return {
    blocked: shouldBlock,
    count: nextCount,
    retryAfterSeconds: shouldBlock ? Math.ceil(CAPTCHA_VERIFY_COOLDOWN_MS / 1000) : 0
  };
};

const clearCaptchaVerifyFailures = (ip) => {
  const key = String(ip || '').trim();
  if (key) captchaVerifyFailures.delete(key);
};

// Tạo thử thách CAPTCHA mới, gắn với sessionId và TỰ ĐỘNG THU HỒI mã cũ cùng phiên (khi làm mới hoặc tải lại trang)
const generateChallenge = (options = {}) => {
  pruneExpired();
  if (challenges.size >= MAX_CHALLENGES) {
    const oldestKey = challenges.keys().next().value;
    if (oldestKey) challenges.delete(oldestKey);
  }

  const sessionId = typeof options === 'string' ? options : (options && typeof options.sessionId === 'string' ? options.sessionId : '');
  const ttlMs = options && Number.isFinite(options.ttlMs) && options.ttlMs > 0 ? options.ttlMs : CAPTCHA_TTL_MS;
  const sessionHash = sessionId.trim() ? hashSession(sessionId) : null;
  const now = Date.now();

  // Thu hồi mã CAPTCHA cũ chưa dùng thuộc cùng phiên để không thể dùng lại mã cũ sau khi bấm "Đổi mã" hoặc F5
  if (sessionHash) {
    const prevId = sessionActiveCaptcha.get(sessionHash);
    if (prevId && challenges.has(prevId)) {
      challenges.delete(prevId);
      retiredChallenges.set(prevId, { reason: 'revoked', retiredAt: now, expiresAt: now + CAPTCHA_TTL_MS });
    }
  }

  let code = '';
  for (let i = 0; i < CAPTCHA_LENGTH; i++) {
    code += ALPHABET[crypto.randomInt(ALPHABET.length)];
  }

  const captchaId = crypto.randomUUID();
  challenges.set(captchaId, {
    answerHash: hashAnswer(code),
    sessionHash,
    createdAt: now,
    expiresAt: now + ttlMs,
    used: false
  });
  if (sessionHash) {
    sessionActiveCaptcha.set(sessionHash, captchaId);
  }

  const challenge = {
    captchaId,
    imageDataUrl: renderCaptchaPng(code),
    expiresInSeconds: Math.max(1, Math.floor(ttlMs / 1000))
  };

  // Hook nội bộ chỉ hoạt động trong môi trường kiểm thử cục bộ (không bao giờ trả ra API công khai)
  if (options && typeof options._onGenerateForTest === 'function') {
    options._onGenerateForTest(code, captchaId);
  }

  return challenge;
};

const verifyChallenge = (captchaId, answer, sessionId = null) => {
  pruneExpired();
  const now = Date.now();

  if (typeof captchaId !== 'string' || typeof answer !== 'string' || !captchaId.trim() || !answer.trim()) {
    return { valid: false, code: 'MISSING', reason: 'Vui lòng nhập đầy đủ mã xác minh CAPTCHA.' };
  }

  const cleanId = captchaId.trim();
  const cleanAnswer = answer.trim().toUpperCase();

  if (cleanId.length > 80 || cleanAnswer.length > 20) {
    return { valid: false, code: 'MALFORMED', reason: 'Dữ liệu mã xác minh CAPTCHA không hợp lệ.' };
  }

  const rec = challenges.get(cleanId);
  if (!rec) {
    const retired = retiredChallenges.get(cleanId);
    if (retired && retired.reason === 'used') {
      return {
        valid: false,
        code: 'REPLAY',
        reason: 'Mã CAPTCHA này đã được sử dụng. Vui lòng nhập mã xác minh mới.'
      };
    }
    if (retired && retired.reason === 'revoked') {
      return {
        valid: false,
        code: 'REVOKED',
        reason: 'Mã CAPTCHA cũ đã bị hủy do bạn làm mới mã. Vui lòng nhập mã mới nhất.'
      };
    }
    if (retired && retired.reason === 'expired') {
      return {
        valid: false,
        code: 'EXPIRED',
        reason: 'Mã CAPTCHA đã hết hạn hiệu lực. Vui lòng nhập mã mới.'
      };
    }
    return {
      valid: false,
      code: 'NOT_FOUND',
      reason: 'Mã CAPTCHA không hợp lệ hoặc đã hết hạn. Vui lòng lấy mã mới.'
    };
  }

  // Kiểm tra gắn phiên (session binding): chặn sử dụng mã CAPTCHA từ phiên khác hoặc sau khi xóa cookie
  if (rec.sessionHash) {
    const providedSid = typeof sessionId === 'string' ? sessionId.trim() : '';
    if (!providedSid || !safeEqualHex(rec.sessionHash, hashSession(providedSid))) {
      // Hủy luôn mã thử thách khi phát hiện nghi vấn đánh cắp/dùng chéo phiên
      challenges.delete(cleanId);
      if (sessionActiveCaptcha.get(rec.sessionHash) === cleanId) {
        sessionActiveCaptcha.delete(rec.sessionHash);
      }
      retiredChallenges.set(cleanId, { reason: 'revoked', retiredAt: now, expiresAt: now + CAPTCHA_TTL_MS });
      return {
        valid: false,
        code: 'SESSION_MISMATCH',
        reason: 'Phiên xác minh CAPTCHA không khớp hoặc đã thay đổi. Vui lòng nhập mã CAPTCHA mới.'
      };
    }
  }

  // Single-use nguyên tử: tiêu hủy ngay lập tức trước mọi kiểm tra để chống replay & race condition đồng thời
  challenges.delete(cleanId);
  if (rec.sessionHash && sessionActiveCaptcha.get(rec.sessionHash) === cleanId) {
    sessionActiveCaptcha.delete(rec.sessionHash);
  }

  if (rec.used || rec.expiresAt <= now) {
    retiredChallenges.set(cleanId, { reason: rec.used ? 'used' : 'expired', retiredAt: now, expiresAt: now + CAPTCHA_TTL_MS });
    return {
      valid: false,
      code: rec.used ? 'REPLAY' : 'EXPIRED',
      reason: 'Mã CAPTCHA đã hết hạn hoặc đã được sử dụng. Vui lòng nhập mã mới.'
    };
  }

  retiredChallenges.set(cleanId, { reason: 'used', retiredAt: now, expiresAt: now + CAPTCHA_TTL_MS });

  if (!ALLOWED_INPUT_REGEX.test(cleanAnswer) || !VALID_ANSWER_REGEX.test(cleanAnswer)) {
    return {
      valid: false,
      code: 'WRONG_FORMAT',
      reason: 'Mã xác minh CAPTCHA không chính xác (phải gồm đúng 5 ký tự trong ảnh).'
    };
  }

  const providedHash = hashAnswer(cleanAnswer);
  if (!safeEqualHex(rec.answerHash, providedHash)) {
    return {
      valid: false,
      code: 'MISMATCH',
      reason: 'Mã xác minh CAPTCHA không chính xác.'
    };
  }

  return { valid: true, code: 'OK', reason: '' };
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

// Helper kiểm thử nội bộ (chỉ dùng cho unit/QA test cục bộ, không lộ qua API)
const _getFailureCount = (ip, email) => {
  let max = 0;
  for (const key of getFailureKeys(ip, email)) {
    const cur = loginFailures.get(key);
    if (cur && cur.count > max) max = cur.count;
  }
  return max;
};

const _forceExpireChallengeForTest = (captchaId) => {
  const rec = challenges.get(String(captchaId || '').trim());
  if (rec) {
    rec.expiresAt = Date.now() - 1000;
    return true;
  }
  return false;
};

const _clearThrottleForTest = (ip) => {
  if (ip) captchaVerifyFailures.delete(String(ip).trim());
};

module.exports = {
  CAPTCHA_LENGTH,
  CAPTCHA_TTL_MS,
  CAPTCHA_FAILURE_THRESHOLD,
  CAPTCHA_VERIFY_MAX_FAILURES,
  CAPTCHA_VERIFY_COOLDOWN_MS,
  hashSession,
  generateChallenge,
  verifyChallenge,
  getCaptchaVerifyThrottle,
  recordCaptchaVerifyFailure,
  clearCaptchaVerifyFailures,
  recordLoginFailure,
  isCaptchaRequired,
  clearLoginFailures,
  _getFailureCount,
  _forceExpireChallengeForTest,
  _clearThrottleForTest
};
