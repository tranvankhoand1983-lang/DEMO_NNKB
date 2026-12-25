const rateLimit = require('express-rate-limit');
const crypto = require('crypto');
const SecurityLog = require('../models/SecurityLog');

// Helper ghi log sự kiện bảo mật & audit không chặn luồng chính
const recordSecurityEvent = (entry) => {
  try {
    SecurityLog.create({
      eventType: entry.eventType || 'SECURITY_EVENT',
      severity: entry.severity || 'info',
      actorId: entry.actorId || null,
      actorEmail: entry.actorEmail || null,
      actorRole: entry.actorRole || null,
      ip: entry.ip || '',
      method: entry.method || '',
      path: entry.path || '',
      statusCode: entry.statusCode || 200,
      message: entry.message || '',
      metadata: entry.metadata || null
    }).catch(() => {});
  } catch {}
};

// 1. Chống NoSQL Injection chuyên sâu
const hasPoisonKey = (obj) => {
  if (!obj || typeof obj !== 'object') return false;
  if (Array.isArray(obj)) return obj.some(hasPoisonKey);
  for (const key of Object.keys(obj)) {
    if (key.startsWith('$') || key.includes('.')) {
      return true;
    }
    if (typeof obj[key] === 'object' && hasPoisonKey(obj[key])) {
      return true;
    }
  }
  return false;
};

const preventNoSqlInjection = (req, res, next) => {
  if (hasPoisonKey(req.body) || hasPoisonKey(req.query) || hasPoisonKey(req.params)) {
    console.warn(`[SECURITY ALERT] Phát hiện hành vi NoSQL Injection từ IP: ${req.ip}`);
    recordSecurityEvent({
      eventType: 'NOSQL_INJECTION',
      severity: 'critical',
      ip: req.ip,
      method: req.method,
      path: req.originalUrl,
      statusCode: 400,
      message: 'Chặn yêu cầu chứa toán tử NoSQL Injection ($, .)'
    });
    return res.status(400).json({
      status: 'error',
      message: 'Cảnh báo an toàn: Phát hiện cấu trúc truy vấn hoặc toán tử NoSQL độc hại!'
    });
  }
  next();
};

// 2. Chống Brute-force dò mật khẩu vào API đăng nhập / đăng ký
// Chỉ tính các lượt thất bại (skipSuccessfulRequests: true) để người dùng đăng nhập hợp lệ không bị khóa oan;
// sau 3 lần sai -> kích hoạt CAPTCHA Backend, quá 20 lần thất bại trong 15 phút -> chặn tạm thời 429.
const authLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 20,
  skipSuccessfulRequests: true,
  standardHeaders: true,
  legacyHeaders: false,
  handler: (req, res) => {
    recordSecurityEvent({
      eventType: 'RATE_LIMIT_HIT',
      severity: 'warning',
      ip: req.ip,
      method: req.method,
      path: req.originalUrl,
      statusCode: 429,
      message: 'Vượt giới hạn số lần đăng nhập/đăng ký (chống Brute-force)'
    });
    return res.status(429).json({
      status: 'error',
      message: 'Quá nhiều lần thử xác thực không thành công từ IP này. Vui lòng thử lại sau 15 phút!'
    });
  }
});

// Giới hạn tần suất tạo mới mã CAPTCHA (chống Bot thu thập/spam tạo mã liên tục)
const captchaGenerateLimiter = rateLimit({
  windowMs: 5 * 60 * 1000,
  max: 30,
  standardHeaders: true,
  legacyHeaders: false,
  handler: (req, res) => {
    recordSecurityEvent({
      eventType: 'CAPTCHA_RATE_LIMIT',
      severity: 'warning',
      ip: req.ip,
      method: req.method,
      path: req.originalUrl,
      statusCode: 429,
      message: 'Vượt giới hạn tần suất tạo mới mã CAPTCHA (nghi vấn Bot)'
    });
    return res.status(429).json({
      status: 'error',
      message: 'Bạn đã yêu cầu tạo mã CAPTCHA quá nhiều lần liên tiếp. Vui lòng chờ vài phút rồi thử lại.'
    });
  }
});

// Giới hạn tổng số request đến API đăng nhập theo IP (áp dụng kể cả khi nhập đúng CAPTCHA/mật khẩu)
const loginRequestLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 60,
  standardHeaders: true,
  legacyHeaders: false,
  handler: (req, res) => {
    recordSecurityEvent({
      eventType: 'LOGIN_FLOOD_RATE_LIMIT',
      severity: 'critical',
      ip: req.ip,
      method: req.method,
      path: req.originalUrl,
      statusCode: 429,
      message: 'Vượt tổng giới hạn tần suất gửi yêu cầu đăng nhập theo IP (chống Bot tự động)'
    });
    return res.status(429).json({
      status: 'error',
      message: 'Hệ thống phát hiện quá nhiều yêu cầu đăng nhập liên tiếp từ địa chỉ mạng của bạn. Vui lòng thử lại sau 15 phút.'
    });
  }
});

// Giới hạn tần suất chung cho toàn bộ API (chống spam/DDoS)
const apiLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 500,
  standardHeaders: true,
  legacyHeaders: false,
  handler: (req, res) => {
    recordSecurityEvent({
      eventType: 'RATE_LIMIT_HIT',
      severity: 'warning',
      ip: req.ip,
      method: req.method,
      path: req.originalUrl,
      statusCode: 429,
      message: 'Vượt giới hạn tần suất API chung (chống DDoS/Spam)'
    });
    return res.status(429).json({
      status: 'error',
      message: 'Hệ thống đang quá tải yêu cầu từ địa chỉ mạng của bạn. Vui lòng thử lại sau ít phút!'
    });
  }
});

// Giới hạn tần suất yêu cầu Quên mật khẩu (chống spam email reset)
const forgotPasswordLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 5,
  standardHeaders: true,
  legacyHeaders: false,
  handler: (req, res) => {
    recordSecurityEvent({
      eventType: 'RATE_LIMIT_HIT',
      severity: 'warning',
      ip: req.ip,
      method: req.method,
      path: req.originalUrl,
      statusCode: 429,
      message: 'Vượt giới hạn yêu cầu đặt lại mật khẩu (chống spam email)'
    });
    return res.status(429).json({
      message: 'Bạn đã gửi quá nhiều yêu cầu đặt lại mật khẩu. Vui lòng thử lại sau 15 phút.'
    });
  }
});

// Giới hạn tần suất gửi mật khẩu mới khi đặt lại (tách riêng khỏi giới hạn gửi email)
const resetPasswordLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 15,
  standardHeaders: true,
  legacyHeaders: false,
  handler: (req, res) => {
    recordSecurityEvent({
      eventType: 'RATE_LIMIT_HIT',
      severity: 'warning',
      ip: req.ip,
      method: req.method,
      path: req.originalUrl,
      statusCode: 429,
      message: 'Vượt giới hạn số lần thử đặt lại mật khẩu'
    });
    return res.status(429).json({
      message: 'Bạn đã thử đặt lại mật khẩu quá nhiều lần. Vui lòng thử lại sau 15 phút.'
    });
  }
});

// Giới hạn tần suất gửi form Liên hệ (chống spam hộp thư cửa hàng)
const contactLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 10,
  standardHeaders: true,
  legacyHeaders: false,
  handler: (req, res) => {
    recordSecurityEvent({
      eventType: 'RATE_LIMIT_HIT',
      severity: 'warning',
      ip: req.ip,
      method: req.method,
      path: req.originalUrl,
      statusCode: 429,
      message: 'Vượt giới hạn gửi lời nhắn liên hệ (chống spam)'
    });
    return res.status(429).json({
      message: 'Bạn đã gửi quá nhiều lời nhắn liên tiếp. Vui lòng thử lại sau 15 phút.'
    });
  }
});

// Giới hạn tần suất gửi OTP xác nhận hợp đồng điện tử (chống spam hộp thư & brute-force)
const contractOtpLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 8,
  standardHeaders: true,
  legacyHeaders: false,
  handler: (req, res) => {
    recordSecurityEvent({
      eventType: 'RATE_LIMIT_HIT',
      severity: 'warning',
      actorId: req.user?.id || null,
      actorEmail: req.user?.email || null,
      ip: req.ip,
      method: req.method,
      path: req.originalUrl,
      statusCode: 429,
      message: 'Vượt giới hạn yêu cầu gửi OTP xác nhận hợp đồng điện tử'
    });
    return res.status(429).json({
      message: 'Bạn đã yêu cầu mã OTP quá nhiều lần liên tiếp. Vui lòng thử lại sau 15 phút.'
    });
  }
});

// Giới hạn tần suất gửi yêu cầu ký / từ chối hợp đồng điện tử
const contractSignLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 15,
  standardHeaders: true,
  legacyHeaders: false,
  handler: (req, res) => {
    recordSecurityEvent({
      eventType: 'RATE_LIMIT_HIT',
      severity: 'warning',
      actorId: req.user?.id || null,
      actorEmail: req.user?.email || null,
      ip: req.ip,
      method: req.method,
      path: req.originalUrl,
      statusCode: 429,
      message: 'Vượt giới hạn thử ký/xác nhận hợp đồng điện tử'
    });
    return res.status(429).json({
      message: 'Bạn đã gửi quá nhiều yêu cầu xác nhận hợp đồng. Vui lòng thử lại sau ít phút.'
    });
  }
});

// Giới hạn tần suất tạo & tải PDF hợp đồng điện tử (bảo vệ RAM máy chủ)
const contractPdfLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 25,
  standardHeaders: true,
  legacyHeaders: false,
  handler: (req, res) => {
    recordSecurityEvent({
      eventType: 'RATE_LIMIT_HIT',
      severity: 'warning',
      actorId: req.user?.id || null,
      actorEmail: req.user?.email || null,
      ip: req.ip,
      method: req.method,
      path: req.originalUrl,
      statusCode: 429,
      message: 'Vượt giới hạn tải xuống tệp PDF hợp đồng điện tử'
    });
    return res.status(429).json({
      message: 'Bạn đã tải PDF hợp đồng quá nhiều lần liên tiếp. Vui lòng chờ vài phút rồi thử lại.'
    });
  }
});

// Bảo vệ chống CSRF cho các request thay đổi dữ liệu xác thực thuần bằng Cookie (không gửi Bearer token)
const createCookieCsrfGuard = (isAllowedOriginFn) => (req, res, next) => {
  if (!['POST', 'PUT', 'PATCH', 'DELETE'].includes(req.method)) return next();
  // Bỏ qua webhook máy chủ-máy chủ (PayOS xác thực bằng chữ ký số HMAC-SHA256)
  if (req.originalUrl.startsWith('/api/payos/webhook') || req.originalUrl.startsWith('/api/payment/webhook')) {
    return next();
  }
  const hasBearer = Boolean(req.headers.authorization && req.headers.authorization.startsWith('Bearer '));
  const hasAuthCookie = Boolean(req.cookies && req.cookies.token);
  if (!hasAuthCookie || hasBearer) return next();

  const originHeader = typeof req.headers.origin === 'string' ? req.headers.origin.trim() : '';
  const refererHeader = typeof req.headers.referer === 'string' ? req.headers.referer.trim() : '';
  let sourceOrigin = originHeader;
  if (!sourceOrigin && refererHeader) {
    try {
      sourceOrigin = new URL(refererHeader).origin;
    } catch {
      sourceOrigin = '';
    }
  }

  if (!sourceOrigin || !isAllowedOriginFn(sourceOrigin)) {
    recordSecurityEvent({
      eventType: 'CSRF_ORIGIN_BLOCKED',
      severity: 'critical',
      ip: req.ip,
      method: req.method,
      path: req.originalUrl,
      statusCode: 403,
      message: `Chặn yêu cầu nghi ngờ CSRF qua Cookie từ nguồn không hợp lệ: ${sourceOrigin || 'missing-origin'}`
    });
    return res.status(403).json({
      message: 'Yêu cầu bị từ chối bởi cơ chế chống CSRF (nguồn gốc không hợp lệ).'
    });
  }
  return next();
};

// 3. Bộ lọc chống XSS đệ quy sâu (deepSanitize)
const sanitizeString = (str) => {
  if (typeof str !== 'string') return str;
  return str
    .replace(/<script\b[^<]*(?:(?!<\/script>)<[^<]*)*<\/script>/gi, '')
    .replace(/<\/?(?:iframe|object|embed|form)\b[^>]*>/gi, '')
    .replace(/\bon\w+\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi, '')
    .replace(/javascript\s*:/gi, '');
};

const deepSanitize = (value, tracker) => {
  if (typeof value === 'string') {
    const cleaned = sanitizeString(value);
    if (cleaned !== value && tracker) tracker.detected = true;
    return cleaned;
  }
  if (Array.isArray(value)) return value.map((v) => deepSanitize(v, tracker));
  if (value && typeof value === 'object') {
    const out = {};
    for (const key of Object.keys(value)) {
      out[key] = deepSanitize(value[key], tracker);
    }
    return out;
  }
  return value;
};

const sanitizeXSS = (req, res, next) => {
  const tracker = { detected: false };
  if (req.body && typeof req.body === 'object') {
    req.body = deepSanitize(req.body, tracker);
  }
  if (req.query && typeof req.query === 'object') {
    req.query = deepSanitize(req.query, tracker);
  }
  if (tracker.detected) {
    recordSecurityEvent({
      eventType: 'XSS_ATTEMPT',
      severity: 'warning',
      ip: req.ip,
      method: req.method,
      path: req.originalUrl,
      statusCode: 200,
      message: 'Phát hiện và đã làm sạch chuỗi nghi ngờ XSS trong dữ liệu gửi lên'
    });
  }
  next();
};

// 4. Ghi Audit Log tự động cho mọi thao tác thay đổi dữ liệu của quản trị viên / nhân viên
const auditAdminActions = (req, res, next) => {
  if (!['POST', 'PUT', 'PATCH', 'DELETE'].includes(req.method)) return next();
  res.on('finish', () => {
    if (req.user && ['admin', 'staff'].includes((req.user.role || '').toLowerCase())) {
      if (req.originalUrl.startsWith('/api/security/logs')) return;
      recordSecurityEvent({
        eventType: 'ADMIN_ACTION',
        severity: res.statusCode >= 400 ? 'warning' : 'info',
        actorId: req.user.id,
        actorEmail: req.user.email,
        actorRole: req.user.role,
        ip: req.ip,
        method: req.method,
        path: req.originalUrl,
        statusCode: res.statusCode,
        message: `${req.user.role.toUpperCase()} thực hiện ${req.method} ${req.originalUrl} (HTTP ${res.statusCode})`
      });
    }
  });
  next();
};

// 5. Xác thực chữ ký số HMAC-SHA256 cho thanh toán PayOS VietQR
const verifyPayOSSignature = (data, checksumKey, signature) => {
  try {
    if (!data || !checksumKey || !signature) return false;
    const sortedKeys = Object.keys(data).sort();
    const signData = sortedKeys.map(k => `${k}=${data[k] ?? ''}`).join('&');
    const computed = crypto.createHmac('sha256', checksumKey).update(signData).digest('hex');
    const a = Buffer.from(computed, 'utf8');
    const b = Buffer.from(String(signature), 'utf8');
    return a.length === b.length && crypto.timingSafeEqual(a, b);
  } catch {
    return false;
  }
};

module.exports = {
  recordSecurityEvent,
  hasPoisonKey,
  deepSanitize,
  preventNoSqlInjection,
  authLimiter,
  captchaGenerateLimiter,
  loginRequestLimiter,
  apiLimiter,
  forgotPasswordLimiter,
  resetPasswordLimiter,
  contactLimiter,
  contractOtpLimiter,
  contractSignLimiter,
  contractPdfLimiter,
  createCookieCsrfGuard,
  sanitizeXSS,
  auditAdminActions,
  verifyPayOSSignature
};
