const User = require('../models/User');
const Conversation = require('../models/Conversation');
const PasswordResetToken = require('../models/PasswordResetToken');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const crypto = require('crypto');
const { verifyTotp } = require('../utils/totp');
const { recordSecurityEvent } = require('../middlewares/securityMiddleware');
const { sendPasswordResetEmail } = require('../utils/emailService');
const {
  hashSession,
  generateChallenge,
  verifyChallenge,
  getCaptchaVerifyThrottle,
  recordCaptchaVerifyFailure,
  clearCaptchaVerifyFailures,
  recordLoginFailure,
  clearLoginFailures
} = require('../utils/captchaService');
const {
  MAX_PASSWORD_HISTORY,
  validateUserPassword,
  validateNewPassword,
  validateAdminPassword,
  checkPasswordSimilarity,
  buildPasswordHistoryEntry,
  checkAgainstPasswordHistory,
  getAdminPasswordRotationStatus
} = require('../utils/passwordPolicy');

// Khóa đồng thời nhẹ tại Backend để chống gửi trùng yêu cầu đăng ký/đặt lại mật khẩu trong cùng 1 thời điểm
const inFlightRegisterEmails = new Set();
const forgotEmailCooldown = new Map(); // email -> lastTimestamp
const FORGOT_COOLDOWN_MS = 60 * 1000;
const RESET_TOKEN_TTL_MS = 15 * 60 * 1000;
// Giới hạn đăng nhập sai theo từng tài khoản (email): sai 5 lần trong 15 phút -> tạm khóa tài khoản 15 phút (lưu MongoDB, chống brute-force đa IP)
const ACCOUNT_LOCK_MAX_FAILURES = 5;
const ACCOUNT_LOCK_WINDOW_MS = 15 * 60 * 1000;
const ACCOUNT_LOCK_DURATION_MS = 15 * 60 * 1000;

const getAccountLockStatus = (user) => {
  if (!user || !user.lockUntil) return { locked: false, retryAfterMinutes: 0 };
  const remainingMs = new Date(user.lockUntil).getTime() - Date.now();
  if (remainingMs <= 0) return { locked: false, retryAfterMinutes: 0 };
  return {
    locked: true,
    retryAfterMinutes: Math.max(1, Math.ceil(remainingMs / 60000)),
    lockUntil: user.lockUntil
  };
};

const recordAccountPasswordFailure = async (user, req, reasonLabel = 'Sai mật khẩu') => {
  if (!user) return { locked: false, attempts: 0, retryAfterMinutes: 0 };
  const now = Date.now();
  const windowExpired = !user.firstFailedLoginAt || (now - new Date(user.firstFailedLoginAt).getTime() > ACCOUNT_LOCK_WINDOW_MS);
  const nextAttempts = windowExpired ? 1 : (Number(user.failedLoginAttempts) || 0) + 1;
  user.failedLoginAttempts = nextAttempts;
  user.firstFailedLoginAt = windowExpired ? new Date(now) : user.firstFailedLoginAt;

  if (nextAttempts >= ACCOUNT_LOCK_MAX_FAILURES) {
    user.lockUntil = new Date(now + ACCOUNT_LOCK_DURATION_MS);
    await user.save();
    recordSecurityEvent({
      eventType: 'ACCOUNT_TEMP_LOCKED',
      severity: String(user.role || '').toLowerCase() === 'admin' ? 'critical' : 'warning',
      actorId: user.id,
      actorEmail: user.email,
      actorRole: user.role,
      ip: req?.ip || '',
      method: 'POST',
      path: '/api/account/login',
      statusCode: 429,
      message: `Tạm khóa tài khoản ${user.email} trong 15 phút sau ${nextAttempts} lần đăng nhập thất bại liên tiếp (${reasonLabel})`
    });
    return {
      locked: true,
      attempts: nextAttempts,
      retryAfterMinutes: Math.ceil(ACCOUNT_LOCK_DURATION_MS / 60000)
    };
  }

  user.lockUntil = null;
  await user.save();
  return { locked: false, attempts: nextAttempts, retryAfterMinutes: 0 };
};

const resetAccountLockState = async (user) => {
  if (!user) return;
  if (user.failedLoginAttempts || user.firstFailedLoginAt || user.lockUntil) {
    user.failedLoginAttempts = 0;
    user.firstFailedLoginAt = null;
    user.lockUntil = null;
    await user.save();
  }
};

const hashResetToken = (raw) => crypto.createHash('sha256').update(String(raw || '')).digest('hex');

// Cookie bảo mật chứa JWT (tự động bật cờ Secure khi truy cập qua HTTPS / Cloudflare Tunnel)
const cookieOptions = (req) => {
  const isHttps = Boolean(
    req?.secure ||
    req?.headers?.['x-forwarded-proto'] === 'https' ||
    process.env.NODE_ENV === 'production' ||
    process.env.COOKIE_SECURE === 'true'
  );
  return {
    httpOnly: true,
    secure: isHttps,
    sameSite: isHttps ? 'none' : 'lax',
    maxAge: 7 * 24 * 3600 * 1000,
    path: '/'
  };
};

// Tương đương CreateToken() bên C#: NameIdentifier, userId, Email, Role, FullName + tokenVersion (tv) để thu hồi phiên
const generateToken = (user) => {
  return jwt.sign(
    {
      id: user.id,
      userId: user.id,
      email: user.email,
      role: user.role,
      fullName: user.fullName,
      tv: user.tokenVersion || 0
    },
    process.env.JWT_SECRET,
    { expiresIn: process.env.JWT_EXPIRES_IN || '7d' }
  );
};

const sendAuth = (req, res, user, extraUserFields = {}) => {
  const token = generateToken(user);
  res.cookie('token', token, cookieOptions(req));
  return res.json({
    token,
    user: {
      id: user.id,
      name: user.fullName || user.name,
      email: user.email,
      phone: user.phone || '',
      address: user.defaultAddress || user.address || '',
      role: user.role,
      ...extraUserFields
    }
  });
};

const verifyPassword = async (plain, stored) => {
  if (!stored || typeof plain !== 'string' || !String(stored).startsWith('$2')) return false;
  try {
    return await bcrypt.compare(plain, stored);
  } catch {
    return false;
  }
};

const escapeRegex = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const findByEmailInsensitive = (email) =>
  User.findOne({ email: { $regex: `^${escapeRegex(email)}$`, $options: 'i' } });

const CAPTCHA_SESSION_COOKIE = 'velmora_captcha_sid';

const captchaCookieOptions = (req) => ({
  ...cookieOptions(req),
  maxAge: 30 * 60 * 1000 // Phiên thử thách CAPTCHA tồn tại 30 phút
});

const readCaptchaSession = (req) => {
  const existing = req?.cookies && typeof req.cookies[CAPTCHA_SESSION_COOKIE] === 'string'
    ? req.cookies[CAPTCHA_SESSION_COOKIE].trim()
    : '';
  return /^[a-f0-9-]{24,64}$/i.test(existing) ? existing : '';
};

const getOrCreateCaptchaSession = (req, res) => {
  const existing = readCaptchaSession(req);
  if (existing) return existing;
  const freshSid = crypto.randomBytes(24).toString('hex');
  res.cookie(CAPTCHA_SESSION_COOKIE, freshSid, captchaCookieOptions(req));
  return freshSid;
};

const issueSessionCaptcha = (req, res) => {
  const sid = getOrCreateCaptchaSession(req, res);
  return generateChallenge({ sessionId: sid });
};

// GET /api/account/captcha — cấp thử thách CAPTCHA ảnh PNG một lần gắn với phiên trình duyệt
exports.getCaptcha = (req, res) => {
  try {
    res.set('Cache-Control', 'no-store, no-cache, must-revalidate, private');
    res.set('Pragma', 'no-cache');
    const challenge = issueSessionCaptcha(req, res);
    return res.json(challenge);
  } catch (err) {
    return res.status(500).json({ message: 'Không thể tạo mã xác minh CAPTCHA.' });
  }
};

// POST /api/account/register
exports.register = async (req, res) => {
  let lockEmail = '';
  try {
    const { fullName, email, password, phone, address } = req.body;
    if (typeof email !== 'string' || typeof password !== 'string' || typeof fullName !== 'string' || !email.trim() || !password || !fullName.trim()) {
      return res.status(400).json({ message: 'Thông tin đăng ký không hợp lệ.' });
    }

    const normalizedEmail = email.trim().toLowerCase();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(normalizedEmail)) {
      return res.status(400).json({ message: 'Định dạng email không hợp lệ.' });
    }
    const cleanRegPhone = typeof phone === 'string' ? phone.trim() : '';
    if (cleanRegPhone && !/^\d{10}$/.test(cleanRegPhone)) {
      return res.status(400).json({ message: 'Số điện thoại phải gồm đúng 10 chữ số (VD: 0912345678).' });
    }

    if (inFlightRegisterEmails.has(normalizedEmail)) {
      return res.status(429).json({ message: 'Yêu cầu đăng ký đang được xử lý, vui lòng đợi trong giây lát.' });
    }
    inFlightRegisterEmails.add(normalizedEmail);
    lockEmail = normalizedEmail;

    // Áp dụng chính sách mật khẩu mạnh thống nhất (>= 12 ký tự, chặn mật khẩu phổ biến/rò rỉ)
    const pwCheck = validateNewPassword(password, 'Mật khẩu');
    if (!pwCheck.valid) {
      recordSecurityEvent({
        eventType: 'WEAK_PASSWORD_BLOCKED',
        severity: 'warning',
        actorEmail: normalizedEmail,
        ip: req.ip,
        method: 'POST',
        path: '/api/account/register',
        statusCode: 400,
        message: `Chặn đăng ký mật khẩu chưa đạt chuẩn mạnh (${normalizedEmail}): ${pwCheck.message}`
      });
      return res.status(400).json({ message: pwCheck.message });
    }

    const existing = await findByEmailInsensitive(normalizedEmail);
    if (existing) return res.status(400).json({ message: 'Email đã tồn tại trong hệ thống.' });

    const user = await User.create({
      id: crypto.randomUUID(),
      fullName: fullName.trim(),
      name: fullName.trim(),
      email: normalizedEmail,
      password: await bcrypt.hash(password, 12),
      passwordUpdatedAt: new Date(),
      passwordHistory: [],
      tokenVersion: 0,
      phone: cleanRegPhone || null,
      defaultAddress: address || null,
      address: address || null,
      role: 'customer',
      provider: 'email',
      isActive: true
    });

    return sendAuth(req, res, user);
  } catch (err) {
    if (err && err.code === 11000) {
      return res.status(400).json({ message: 'Email đã tồn tại trong hệ thống.' });
    }
    return res.status(500).json({ message: 'Có lỗi xảy ra khi đăng ký tài khoản.' });
  } finally {
    if (lockEmail) inFlightRegisterEmails.delete(lockEmail);
  }
};

// POST /api/account/login
exports.login = async (req, res) => {
  try {
    const email = typeof req.body.email === 'string' ? req.body.email.trim().toLowerCase() : '';
    const password = typeof req.body.password === 'string' ? req.body.password : '';
    const otpCode = typeof req.body.otpCode === 'string' ? req.body.otpCode.trim() : '';
    const twoFactorToken = typeof req.body.twoFactorToken === 'string' ? req.body.twoFactorToken.trim() : '';
    const captchaId = typeof req.body.captchaId === 'string' ? req.body.captchaId.trim() : '';
    const captchaAnswer = typeof req.body.captchaAnswer === 'string' ? req.body.captchaAnswer.trim() : '';
    const requestCaptchaSid = readCaptchaSession(req);

    if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      return res.status(400).json({ message: 'Định dạng email không hợp lệ.' });
    }

    // 0. Kiểm tra tạm chặn chống Bot nếu IP gửi mã CAPTCHA sai/thiếu liên tục quá ngưỡng
    const botThrottle = getCaptchaVerifyThrottle(req.ip);
    if (botThrottle.blocked) {
      res.set('Retry-After', String(botThrottle.retryAfterSeconds));
      recordSecurityEvent({
        eventType: 'BOT_SUSPECTED',
        severity: 'critical',
        actorEmail: email || null,
        ip: req.ip,
        method: 'POST',
        path: '/api/account/login',
        statusCode: 429,
        message: `Chặn IP nghi vấn Bot xác thực CAPTCHA liên tiếp (còn ${botThrottle.retryAfterSeconds}s)`
      });
      return res.status(429).json({
        retryAfterSeconds: botThrottle.retryAfterSeconds,
        message: `Phát hiện nhiều lần xác minh CAPTCHA thất bại liên tiếp. Vui lòng thử lại sau ${botThrottle.retryAfterSeconds} giây.`
      });
    }

    // Kiểm tra trước ở bộ nhớ xem đây có phải bước 2 nhập mã 2FA OTP hợp lệ (đã vượt qua CAPTCHA + mật khẩu ở bước 1)
    let decoded2FA = null;
    if (otpCode && twoFactorToken) {
      try {
        const verified = jwt.verify(twoFactorToken, process.env.JWT_SECRET);
        const sidMatch = !verified.sidHash || (requestCaptchaSid && verified.sidHash === hashSession(requestCaptchaSid));
        if (
          verified &&
          verified.purpose === 'login_2fa' &&
          String(verified.email || '').toLowerCase() === email &&
          sidMatch
        ) {
          decoded2FA = verified;
        }
      } catch {
        decoded2FA = null;
      }
    }

    // 1. BẮT BUỘC xác minh CAPTCHA tại Backend TRƯỚC MỌI truy vấn tài khoản (chống bỏ qua CAPTCHA & chống dò tài khoản)
    if (!decoded2FA) {
      if (!captchaId || !captchaAnswer) {
        const failInfo = recordCaptchaVerifyFailure(req.ip);
        recordSecurityEvent({
          eventType: failInfo.blocked ? 'BOT_SUSPECTED' : 'CAPTCHA_MISSING_BYPASS',
          severity: failInfo.blocked ? 'critical' : 'warning',
          actorEmail: email || null,
          ip: req.ip,
          method: 'POST',
          path: '/api/account/login',
          statusCode: failInfo.blocked ? 429 : 403,
          message: `Từ chối đăng nhập thiếu mã CAPTCHA (${email || 'unknown'}) — lần ${failInfo.count}`
        });
        if (failInfo.blocked) {
          res.set('Retry-After', String(failInfo.retryAfterSeconds));
          return res.status(429).json({
            retryAfterSeconds: failInfo.retryAfterSeconds,
            message: `Phát hiện hành vi gửi yêu cầu thiếu CAPTCHA liên tiếp. Vui lòng thử lại sau ${failInfo.retryAfterSeconds} giây.`
          });
        }
        return res.status(403).json({
          requiresCaptcha: true,
          captcha: issueSessionCaptcha(req, res),
          message: 'Vui lòng nhập mã xác minh CAPTCHA để đăng nhập.'
        });
      }

      const capCheck = verifyChallenge(captchaId, captchaAnswer, requestCaptchaSid);
      if (!capCheck.valid) {
        const failInfo = recordCaptchaVerifyFailure(req.ip);
        const evtType =
          capCheck.code === 'REPLAY' || capCheck.code === 'REVOKED'
            ? 'CAPTCHA_REPLAY_ATTEMPT'
            : capCheck.code === 'SESSION_MISMATCH'
            ? 'CAPTCHA_SESSION_MISMATCH'
            : 'CAPTCHA_FAILED';
        const evtSeverity =
          evtType === 'CAPTCHA_REPLAY_ATTEMPT' || evtType === 'CAPTCHA_SESSION_MISMATCH' || failInfo.blocked
            ? 'critical'
            : 'warning';
        recordSecurityEvent({
          eventType: evtType,
          severity: evtSeverity,
          actorEmail: email || null,
          ip: req.ip,
          method: 'POST',
          path: '/api/account/login',
          statusCode: failInfo.blocked ? 429 : 400,
          message: `Xác minh CAPTCHA thất bại [${capCheck.code}] (${email}): ${capCheck.reason}`
        });
        if (failInfo.blocked) {
          recordSecurityEvent({
            eventType: 'BOT_SUSPECTED',
            severity: 'critical',
            actorEmail: email || null,
            ip: req.ip,
            method: 'POST',
            path: '/api/account/login',
            statusCode: 429,
            message: `Kích hoạt tạm chặn Bot ${failInfo.retryAfterSeconds}s sau ${failInfo.count} lần xác minh CAPTCHA sai liên tiếp`
          });
          res.set('Retry-After', String(failInfo.retryAfterSeconds));
          return res.status(429).json({
            retryAfterSeconds: failInfo.retryAfterSeconds,
            message: `Phát hiện nhiều lần xác minh CAPTCHA thất bại liên tiếp. Vui lòng thử lại sau ${failInfo.retryAfterSeconds} giây.`
          });
        }
        return res.status(400).json({
          requiresCaptcha: true,
          captcha: issueSessionCaptcha(req, res),
          message: capCheck.reason
        });
      }

      // CAPTCHA hợp lệ -> xóa bộ đếm sai CAPTCHA của IP này
      clearCaptchaVerifyFailures(req.ip);
    }

    // 2. Truy vấn tài khoản & kiểm tra trạng thái khóa tạm thời theo từng tài khoản (chống brute-force đa IP)
    const user = await findByEmailInsensitive(email);
    const lockStatus = getAccountLockStatus(user);
    if (lockStatus.locked) {
      recordSecurityEvent({
        eventType: 'LOGIN_BLOCKED_LOCKED',
        severity: String(user.role || '').toLowerCase() === 'admin' ? 'critical' : 'warning',
        actorId: user.id,
        actorEmail: user.email,
        actorRole: user.role,
        ip: req.ip,
        method: 'POST',
        path: '/api/account/login',
        statusCode: 429,
        message: `Chặn đăng nhập tài khoản đang bị khóa tạm (${user.email}, còn ~${lockStatus.retryAfterMinutes} phút)`
      });
      return res.status(429).json({
        locked: true,
        retryAfterMinutes: lockStatus.retryAfterMinutes,
        requiresCaptcha: true,
        captcha: issueSessionCaptcha(req, res),
        message: `Tài khoản tạm thời bị khóa do đăng nhập sai quá ${ACCOUNT_LOCK_MAX_FAILURES} lần trong 15 phút. Vui lòng thử lại sau ${lockStatus.retryAfterMinutes} phút hoặc sử dụng chức năng Quên mật khẩu.`
      });
    }

    // Xác nhận bổ sung bước 2FA khớp chính xác user trong DB
    const isValid2FAStep2 = Boolean(
      decoded2FA &&
      user &&
      decoded2FA.id === user.id &&
      user.twoFactorEnabled &&
      user.twoFactorSecret
    );
    if (decoded2FA && !isValid2FAStep2) {
      return res.status(403).json({
        requiresCaptcha: true,
        captcha: issueSessionCaptcha(req, res),
        message: 'Phiên xác thực 2FA không hợp lệ. Vui lòng nhập mã xác minh CAPTCHA để đăng nhập lại.'
      });
    }

    // 3. Chặn mật khẩu quá đơn giản ngay từ bước đăng nhập
    const pwCheck = validateUserPassword(password);
    if (!pwCheck.valid) {
      recordLoginFailure(req.ip, email);
      const acctLock = user ? await recordAccountPasswordFailure(user, req, 'Mật khẩu không đạt chuẩn an toàn') : { locked: false };
      recordSecurityEvent({
        eventType: 'WEAK_PASSWORD_BLOCKED',
        severity: 'warning',
        actorEmail: email || null,
        ip: req.ip,
        method: 'POST',
        path: '/api/account/login',
        statusCode: acctLock.locked ? 429 : 400,
        message: `Chặn đăng nhập với mật khẩu quá đơn giản (${email || 'unknown'}): ${pwCheck.message}`
      });
      if (acctLock.locked) {
        return res.status(429).json({
          locked: true,
          retryAfterMinutes: acctLock.retryAfterMinutes,
          requiresCaptcha: true,
          captcha: issueSessionCaptcha(req, res),
          message: `Tài khoản tạm thời bị khóa ${acctLock.retryAfterMinutes} phút do đăng nhập sai quá ${ACCOUNT_LOCK_MAX_FAILURES} lần trong 15 phút.`
        });
      }
      return res.status(400).json({
        message: pwCheck.message,
        requiresCaptcha: true,
        captcha: issueSessionCaptcha(req, res)
      });
    }

    if (!user || !user.password) {
      recordLoginFailure(req.ip, email);
      recordSecurityEvent({
        eventType: 'LOGIN_FAILED',
        severity: 'warning',
        actorEmail: email || null,
        ip: req.ip,
        method: 'POST',
        path: '/api/account/login',
        statusCode: 401,
        message: `Đăng nhập thất bại: không tìm thấy tài khoản (${email})`
      });
      return res.status(401).json({
        message: 'Email hoặc mật khẩu không chính xác.',
        requiresCaptcha: true,
        captcha: issueSessionCaptcha(req, res)
      });
    }

    const ok = await verifyPassword(password, user.password);
    if (!ok) {
      recordLoginFailure(req.ip, email);
      const acctLock = await recordAccountPasswordFailure(user, req, 'Sai mật khẩu');
      recordSecurityEvent({
        eventType: 'LOGIN_FAILED',
        severity: user.role === 'admin' ? 'critical' : 'warning',
        actorId: user.id,
        actorEmail: user.email,
        actorRole: user.role,
        ip: req.ip,
        method: 'POST',
        path: '/api/account/login',
        statusCode: acctLock.locked ? 429 : 401,
        message: `Sai mật khẩu đăng nhập tài khoản ${user.email} (lần ${acctLock.attempts}/${ACCOUNT_LOCK_MAX_FAILURES})`
      });
      if (acctLock.locked) {
        return res.status(429).json({
          locked: true,
          retryAfterMinutes: acctLock.retryAfterMinutes,
          requiresCaptcha: true,
          captcha: issueSessionCaptcha(req, res),
          message: `Tài khoản tạm thời bị khóa ${acctLock.retryAfterMinutes} phút do đăng nhập sai quá ${ACCOUNT_LOCK_MAX_FAILURES} lần trong 15 phút. Vui lòng thử lại sau hoặc dùng Quên mật khẩu.`
        });
      }
      return res.status(401).json({
        message: 'Email hoặc mật khẩu không chính xác.',
        requiresCaptcha: true,
        captcha: issueSessionCaptcha(req, res)
      });
    }

    if (!user.isActive) {
      return res.status(401).json({
        message: 'Tài khoản của bạn đã bị khóa. Vui lòng liên hệ quản trị viên.',
        requiresCaptcha: true,
        captcha: issueSessionCaptcha(req, res)
      });
    }

    // Xác thực 2 yếu tố (TOTP 2FA) nếu tài khoản đã bật
    if (user.twoFactorEnabled && user.twoFactorSecret) {
      if (!otpCode) {
        const twoFactorStepToken = jwt.sign(
          {
            id: user.id,
            userId: user.id,
            email: user.email,
            sidHash: requestCaptchaSid ? hashSession(requestCaptchaSid) : null,
            purpose: 'login_2fa'
          },
          process.env.JWT_SECRET,
          { expiresIn: '5m' }
        );
        return res.status(200).json({
          requires2FA: true,
          twoFactorToken: twoFactorStepToken,
          message: 'Vui lòng nhập mã xác thực 2FA (6 chữ số) từ ứng dụng Authenticator.'
        });
      }
      if (!verifyTotp(user.twoFactorSecret, otpCode)) {
        recordLoginFailure(req.ip, email);
        const acctLock = await recordAccountPasswordFailure(user, req, 'Sai mã 2FA OTP');
        recordSecurityEvent({
          eventType: 'LOGIN_FAILED',
          severity: 'critical',
          actorId: user.id,
          actorEmail: user.email,
          actorRole: user.role,
          ip: req.ip,
          method: 'POST',
          path: '/api/account/login',
          statusCode: acctLock.locked ? 429 : 401,
          message: `Nhập sai mã 2FA (OTP) cho tài khoản ${user.email} (lần ${acctLock.attempts}/${ACCOUNT_LOCK_MAX_FAILURES})`
        });
        if (acctLock.locked) {
          return res.status(429).json({
            locked: true,
            retryAfterMinutes: acctLock.retryAfterMinutes,
            requiresCaptcha: true,
            captcha: issueSessionCaptcha(req, res),
            message: `Tài khoản tạm thời bị khóa ${acctLock.retryAfterMinutes} phút do nhập sai xác thực quá ${ACCOUNT_LOCK_MAX_FAILURES} lần trong 15 phút.`
          });
        }
        const resp = { message: 'Mã xác thực 2FA không chính xác hoặc đã hết hạn.' };
        if (!isValid2FAStep2) {
          resp.requiresCaptcha = true;
          resp.captcha = issueSessionCaptcha(req, res);
        }
        return res.status(401).json(resp);
      }
    }

    // Đăng nhập thành công -> xóa bộ đếm thất bại & trạng thái khóa tạm của tài khoản
    clearLoginFailures(req.ip, email);
    await resetAccountLockState(user);

    // Chính sách bảo mật Admin: bắt buộc đổi mật khẩu định kỳ sau mỗi 30 ngày
    const rotation = getAdminPasswordRotationStatus(user);
    if (rotation.isAdmin && rotation.expired) {
      recordSecurityEvent({
        eventType: 'PASSWORD_EXPIRED_ADMIN',
        severity: 'warning',
        actorId: user.id,
        actorEmail: user.email,
        actorRole: user.role,
        ip: req.ip,
        method: 'POST',
        path: '/api/account/login',
        statusCode: 200,
        message: `Mật khẩu quản trị đã quá hạn ${rotation.passwordAgeDays}/${rotation.maxAgeDays} ngày — yêu cầu đổi mật khẩu mới`
      });

      const tempToken = jwt.sign(
        { id: user.id, userId: user.id, email: user.email, role: user.role, purpose: 'force_password_change' },
        process.env.JWT_SECRET,
        { expiresIn: '10m' }
      );

      return res.status(200).json({
        requiresPasswordChange: true,
        tempToken,
        passwordAgeDays: rotation.passwordAgeDays,
        maxAgeDays: rotation.maxAgeDays,
        message: `Mật khẩu tài khoản quản trị đã quá ${rotation.maxAgeDays} ngày (${rotation.passwordAgeDays} ngày chưa đổi). Vui lòng đổi mật khẩu mới khác biệt với mật khẩu cũ để tiếp tục.`
      });
    }

    recordSecurityEvent({
      eventType: 'LOGIN_SUCCESS',
      severity: 'info',
      actorId: user.id,
      actorEmail: user.email,
      actorRole: user.role,
      ip: req.ip,
      method: 'POST',
      path: '/api/account/login',
      statusCode: 200,
      message: `Đăng nhập thành công (${user.role})`
    });

    return sendAuth(req, res, user, { avatar: user.avatar });
  } catch (err) {
    console.error('[Login Error]:', err);
    return res.status(500).json({ message: 'Có lỗi hệ thống xảy ra khi xác thực đăng nhập. Vui lòng thử lại sau.' });
  }
};

// POST /api/account/force-change-password — đổi mật khẩu bắt buộc cho Admin khi quá hạn 30 ngày
exports.forceChangePassword = async (req, res) => {
  try {
    const { tempToken, currentPassword, newPassword } = req.body || {};
    if (typeof tempToken !== 'string' || !tempToken) {
      return res.status(401).json({ message: 'Phiên đổi mật khẩu không hợp lệ hoặc đã hết hạn.' });
    }

    let decoded;
    try {
      decoded = jwt.verify(tempToken, process.env.JWT_SECRET);
    } catch {
      return res.status(401).json({ message: 'Phiên đổi mật khẩu đã hết hạn. Vui lòng đăng nhập lại.' });
    }

    if (decoded.purpose !== 'force_password_change') {
      return res.status(401).json({ message: 'Token đổi mật khẩu không hợp lệ.' });
    }

    const user = await User.findOne({ id: decoded.id || decoded.userId });
    if (!user || !user.password) {
      return res.status(404).json({ message: 'Không tìm thấy tài khoản.' });
    }
    if (!user.isActive) {
      return res.status(401).json({ message: 'Tài khoản của bạn đã bị khóa.' });
    }

    const ok = await verifyPassword(String(currentPassword || ''), user.password);
    if (!ok) {
      return res.status(400).json({ field: 'currentPassword', message: 'Mật khẩu hiện tại không đúng.' });
    }

    const pwCheck = validateAdminPassword(String(newPassword || ''));
    if (!pwCheck.valid) {
      return res.status(400).json({ field: 'newPassword', message: pwCheck.message });
    }

    const directSim = checkPasswordSimilarity(currentPassword, newPassword);
    if (directSim.tooSimilar) {
      recordSecurityEvent({
        eventType: 'PASSWORD_TOO_SIMILAR',
        severity: 'warning',
        actorId: user.id,
        actorEmail: user.email,
        actorRole: user.role,
        ip: req.ip,
        method: 'POST',
        path: '/api/account/force-change-password',
        statusCode: 400,
        message: `Admin đặt mật khẩu mới quá sát mật khẩu cũ: ${directSim.reason}`
      });
      return res.status(400).json({ field: 'newPassword', message: directSim.reason });
    }

    const histSim = await checkAgainstPasswordHistory(newPassword, user.passwordHistory);
    if (histSim.tooSimilar) {
      recordSecurityEvent({
        eventType: 'PASSWORD_TOO_SIMILAR',
        severity: 'warning',
        actorId: user.id,
        actorEmail: user.email,
        actorRole: user.role,
        ip: req.ip,
        method: 'POST',
        path: '/api/account/force-change-password',
        statusCode: 400,
        message: `Admin đặt mật khẩu quá sát lịch sử mật khẩu cũ: ${histSim.reason}`
      });
      return res.status(400).json({ field: 'newPassword', message: histSim.reason });
    }

    const oldEntry = await buildPasswordHistoryEntry(currentPassword, user.password);
    const nextHistory = [oldEntry, ...(Array.isArray(user.passwordHistory) ? user.passwordHistory : [])].slice(
      0,
      MAX_PASSWORD_HISTORY
    );

    user.password = await bcrypt.hash(newPassword, 12);
    user.passwordUpdatedAt = new Date();
    user.passwordHistory = nextHistory;
    user.tokenVersion = (user.tokenVersion || 0) + 1;
    await user.save();

    recordSecurityEvent({
      eventType: 'PASSWORD_CHANGED',
      severity: 'info',
      actorId: user.id,
      actorEmail: user.email,
      actorRole: user.role,
      ip: req.ip,
      method: 'POST',
      path: '/api/account/force-change-password',
      statusCode: 200,
      message: 'Admin đã hoàn tất đổi mật khẩu định kỳ 30 ngày (Bcrypt cost 12, khác biệt mật khẩu cũ)'
    });

    return sendAuth(req, res, user, { avatar: user.avatar });
  } catch (err) {
    console.error('[Login Error]:', err);
    return res.status(500).json({ message: 'Có lỗi hệ thống xảy ra khi xác thực đăng nhập. Vui lòng thử lại sau.' });
  }
};

// POST /api/account/google-login  body: { token: <Google OAuth access_token> }
// Giống C#: xác minh token với Google userinfo. Bổ sung kiểm tra audience (client id) để
// chặn token được cấp cho ứng dụng khác (token substitution).
exports.googleLogin = async (req, res) => {
  try {
    const accessToken = req.body && req.body.token;
    if (typeof accessToken !== 'string' || !accessToken) {
      return res.status(400).send('Invalid Google Token');
    }

    const expectedClientId = process.env.GOOGLE_CLIENT_ID;
    if (expectedClientId) {
      const infoRes = await fetch(`https://oauth2.googleapis.com/tokeninfo?access_token=${encodeURIComponent(accessToken)}`);
      if (!infoRes.ok) return res.status(400).send('Invalid Google Token');
      const info = await infoRes.json();
      const aud = info.aud || info.azp;
      if (aud !== expectedClientId) return res.status(400).send('Invalid Google Token Audience');
    }

    const userInfoRes = await fetch('https://www.googleapis.com/oauth2/v3/userinfo', {
      headers: { Authorization: `Bearer ${accessToken}` }
    });
    if (!userInfoRes.ok) return res.status(400).send('Invalid Google Token');

    const payload = await userInfoRes.json();
    if (!payload || !payload.email) return res.status(400).send('Invalid Google Token Payload');

    let user = await User.findOne({ email: payload.email });
    if (!user) {
      user = await User.create({
        id: crypto.randomUUID(),
        fullName: payload.name || 'Google User',
        name: payload.name || 'Google User',
        email: payload.email,
        avatar: payload.picture || null,
        role: 'customer',
        provider: 'google',
        isActive: true
      });
    }

    if (!user.isActive) {
      return res.status(401).send('Tài khoản của bạn đã bị khóa. Vui lòng liên hệ quản trị viên.');
    }

    return sendAuth(req, res, user, { avatar: user.avatar, provider: user.provider });
  } catch (err) {
    return res.status(500).send(err.message);
  }
};

// PUT /api/account/change-password  body: { currentPassword, newPassword }
exports.changePassword = async (req, res) => {
  try {
    const user = await User.findOne({ id: req.user.id });
    if (!user) return res.status(404).json({ message: 'Không tìm thấy tài khoản.' });

    if (!user.password) {
      return res.status(400).json({ message: 'Tài khoản đăng nhập qua Google không thể đổi mật khẩu tại đây.' });
    }

    const { currentPassword, newPassword } = req.body;
    if (typeof currentPassword !== 'string' || typeof newPassword !== 'string' || !newPassword) {
      return res.status(400).json({ message: 'Dữ liệu không hợp lệ.' });
    }

    const ok = await verifyPassword(currentPassword, user.password);
    if (!ok) return res.status(400).json({ field: 'currentPassword', message: 'Mật khẩu hiện tại không đúng.' });

    const isAdmin = String(user.role || '').toLowerCase() === 'admin';
    const pwCheck = isAdmin ? validateAdminPassword(newPassword) : validateNewPassword(newPassword, 'Mật khẩu mới');
    if (!pwCheck.valid) {
      return res.status(400).json({ field: 'newPassword', message: pwCheck.message });
    }

    // Không cho phép dùng lại mật khẩu hiện tại (kiểm tra tại Backend cho cả khách hàng & quản trị viên)
    const sameAsCurrent = await verifyPassword(newPassword, user.password);
    if (sameAsCurrent || currentPassword === newPassword) {
      return res.status(400).json({ field: 'newPassword', message: 'Mật khẩu mới không được trùng với mật khẩu hiện tại.' });
    }

    if (isAdmin) {
      const directSim = checkPasswordSimilarity(currentPassword, newPassword);
      if (directSim.tooSimilar) {
        recordSecurityEvent({
          eventType: 'PASSWORD_TOO_SIMILAR',
          severity: 'warning',
          actorId: user.id,
          actorEmail: user.email,
          actorRole: user.role,
          ip: req.ip,
          method: req.method,
          path: '/api/account/change-password',
          statusCode: 400,
          message: `Admin đặt mật khẩu mới quá sát mật khẩu cũ: ${directSim.reason}`
        });
        return res.status(400).json({ field: 'newPassword', message: directSim.reason });
      }
    }

    const histSim = await checkAgainstPasswordHistory(newPassword, user.passwordHistory);
    if (histSim.tooSimilar) {
      return res.status(400).json({ field: 'newPassword', message: histSim.reason });
    }

    const oldEntry = await buildPasswordHistoryEntry(currentPassword, user.password);
    user.passwordHistory = [oldEntry, ...(Array.isArray(user.passwordHistory) ? user.passwordHistory : [])].slice(
      0,
      MAX_PASSWORD_HISTORY
    );
    user.password = await bcrypt.hash(newPassword, 12);
    user.passwordUpdatedAt = new Date();
    // Thu hồi các phiên JWT cũ trên thiết bị khác và cấp phiên mới cho thiết bị hiện tại
    user.tokenVersion = (user.tokenVersion || 0) + 1;
    await user.save();

    recordSecurityEvent({
      eventType: 'PASSWORD_CHANGED',
      severity: 'info',
      actorId: user.id,
      actorEmail: user.email,
      actorRole: user.role,
      ip: req.ip,
      method: req.method,
      path: '/api/account/change-password',
      statusCode: 200,
      message: `Tài khoản ${user.email} (${user.role}) đã đổi mật khẩu thành công (thu hồi phiên cũ)`
    });

    const newToken = generateToken(user);
    res.cookie('token', newToken, cookieOptions(req));
    return res.json({ message: 'Mật khẩu đã được thay đổi thành công.', token: newToken });
  } catch (err) {
    return res.status(500).json({ message: 'Không thể thay đổi mật khẩu lúc này.' });
  }
};

// POST /api/account/forgot-password — Quy trình bảo mật thực tế: tạo token một lần (15 phút), gửi email, KHÔNG lộ sự tồn tại email hay mật khẩu
exports.forgotPassword = async (req, res) => {
  try {
    const raw = req.body && req.body.email;
    if (typeof raw !== 'string' || !raw.trim()) {
      return res.status(400).json({ message: 'Vui lòng nhập địa chỉ email.' });
    }
    const normalizedEmail = raw.trim().toLowerCase();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(normalizedEmail)) {
      return res.status(400).json({ message: 'Định dạng email không hợp lệ.' });
    }

    const genericSuccess =
      'Nếu địa chỉ email đã được đăng ký trong hệ thống, chúng tôi đã gửi hướng dẫn kèm liên kết đặt lại mật khẩu (hiệu lực 15 phút). Vui lòng kiểm tra hộp thư đến hoặc thư rác.';

    const lastSent = forgotEmailCooldown.get(normalizedEmail) || 0;
    if (Date.now() - lastSent < FORGOT_COOLDOWN_MS) {
      return res.status(429).json({
        message: 'Bạn vừa gửi yêu cầu cho email này. Vui lòng đợi 60 giây trước khi yêu cầu lại.'
      });
    }
    forgotEmailCooldown.set(normalizedEmail, Date.now());

    const user = await findByEmailInsensitive(normalizedEmail);
    if (!user || user.provider === 'google' || !user.isActive) {
      recordSecurityEvent({
        eventType: 'PASSWORD_RESET_REQUESTED',
        severity: 'info',
        actorEmail: normalizedEmail,
        ip: req.ip,
        method: 'POST',
        path: '/api/account/forgot-password',
        statusCode: 200,
        message: `Yêu cầu đặt lại mật khẩu cho email chưa đăng ký hoặc Google/bị khóa (${normalizedEmail})`
      });
      return res.json({ message: genericSuccess });
    }

    // Vô hiệu hóa các token reset cũ chưa dùng của user này
    await PasswordResetToken.updateMany(
      { userId: user.id, usedAt: null },
      { $set: { usedAt: new Date() } }
    );

    const rawToken = crypto.randomBytes(32).toString('hex');
    const tokenDoc = await PasswordResetToken.create({
      id: crypto.randomUUID(),
      userId: user.id,
      email: user.email,
      tokenHash: hashResetToken(rawToken),
      expiresAt: new Date(Date.now() + RESET_TOKEN_TTL_MS),
      usedAt: null
    });

    const emailRes = await sendPasswordResetEmail({
      user,
      resetToken: rawToken,
      tokenId: tokenDoc.id
    });

    recordSecurityEvent({
      eventType: 'PASSWORD_RESET_REQUESTED',
      severity: 'info',
      actorId: user.id,
      actorEmail: user.email,
      actorRole: user.role,
      ip: req.ip,
      method: 'POST',
      path: '/api/account/forgot-password',
      statusCode: 200,
      message: `Đã tạo liên kết đặt lại mật khẩu 15 phút cho ${user.email} (Email status: ${emailRes?.log?.status || 'unknown'})`
    });

    return res.json({ message: genericSuccess });
  } catch (err) {
    return res.status(500).json({ message: 'Không thể xử lý yêu cầu đặt lại mật khẩu lúc này.' });
  }
};

// GET /api/account/reset-password/verify?token=...
exports.verifyResetToken = async (req, res) => {
  try {
    const rawToken = typeof req.query.token === 'string' ? req.query.token.trim() : '';
    if (!rawToken || rawToken.length < 32) {
      return res.status(400).json({ valid: false, message: 'Liên kết đặt lại mật khẩu không hợp lệ.' });
    }
    const tokenDoc = await PasswordResetToken.findOne({ tokenHash: hashResetToken(rawToken) }).lean();
    if (!tokenDoc || tokenDoc.usedAt || new Date(tokenDoc.expiresAt) <= new Date()) {
      return res.status(400).json({
        valid: false,
        message: 'Liên kết đặt lại mật khẩu đã hết hạn hoặc đã được sử dụng.'
      });
    }
    return res.json({ valid: true, expiresAt: tokenDoc.expiresAt });
  } catch {
    return res.status(500).json({ valid: false, message: 'Không thể xác minh liên kết.' });
  }
};

// POST /api/account/reset-password — body: { token, newPassword }
exports.resetPassword = async (req, res) => {
  try {
    const rawToken = typeof req.body?.token === 'string' ? req.body.token.trim() : '';
    const newPassword = typeof req.body?.newPassword === 'string' ? req.body.newPassword : '';

    if (!rawToken || rawToken.length < 32) {
      return res.status(400).json({ message: 'Liên kết đặt lại mật khẩu không hợp lệ.' });
    }

    const tokenDoc = await PasswordResetToken.findOne({ tokenHash: hashResetToken(rawToken) });
    if (!tokenDoc || tokenDoc.usedAt || new Date(tokenDoc.expiresAt) <= new Date()) {
      return res.status(400).json({ message: 'Liên kết đặt lại mật khẩu đã hết hạn hoặc đã được sử dụng.' });
    }

    const user = await User.findOne({ id: tokenDoc.userId });
    if (!user || !user.isActive) {
      return res.status(404).json({ message: 'Tài khoản không tồn tại hoặc đã bị khóa.' });
    }

    const isAdmin = String(user.role || '').toLowerCase() === 'admin';
    const pwCheck = isAdmin ? validateAdminPassword(newPassword) : validateNewPassword(newPassword, 'Mật khẩu mới');
    if (!pwCheck.valid) {
      return res.status(400).json({ field: 'newPassword', message: pwCheck.message });
    }

    // Không cho phép đặt lại mật khẩu trùng với mật khẩu hiện tại
    if (user.password && (await verifyPassword(newPassword, user.password))) {
      return res.status(400).json({
        field: 'newPassword',
        message: 'Mật khẩu mới không được trùng với mật khẩu hiện tại.'
      });
    }

    const histSim = await checkAgainstPasswordHistory(newPassword, user.passwordHistory);
    if (histSim.tooSimilar) {
      return res.status(400).json({ field: 'newPassword', message: histSim.reason });
    }

    // Đánh dấu token đã sử dụng nguyên tử (atomic) để chống dùng lại token đồng thời
    const consumed = await PasswordResetToken.findOneAndUpdate(
      { _id: tokenDoc._id, usedAt: null },
      { $set: { usedAt: new Date() } },
      { new: true }
    );
    if (!consumed) {
      return res.status(400).json({ message: 'Liên kết đặt lại mật khẩu đã được sử dụng.' });
    }

    if (user.password && user.password.startsWith('$2')) {
      user.passwordHistory = [
        { hash: user.password, coreHash: null, trigrams: [], changedAt: new Date() },
        ...(Array.isArray(user.passwordHistory) ? user.passwordHistory : [])
      ].slice(0, MAX_PASSWORD_HISTORY);
    }

    user.password = await bcrypt.hash(newPassword, 12);
    user.passwordUpdatedAt = new Date();
    // Thu hồi toàn bộ phiên đăng nhập cũ và mở khóa tạm nếu tài khoản từng bị khóa do nhập sai
    user.tokenVersion = (user.tokenVersion || 0) + 1;
    user.failedLoginAttempts = 0;
    user.firstFailedLoginAt = null;
    user.lockUntil = null;
    await user.save();

    clearLoginFailures(req.ip, user.email);

    recordSecurityEvent({
      eventType: 'PASSWORD_RESET_COMPLETED',
      severity: 'info',
      actorId: user.id,
      actorEmail: user.email,
      actorRole: user.role,
      ip: req.ip,
      method: 'POST',
      path: '/api/account/reset-password',
      statusCode: 200,
      message: `Đặt lại mật khẩu thành công qua liên kết email xác thực và đã thu hồi toàn bộ phiên cũ (${user.email})`
    });

    return res.json({ message: 'Đặt lại mật khẩu thành công! Bạn có thể đăng nhập bằng mật khẩu mới ngay bây giờ.' });
  } catch (err) {
    return res.status(500).json({ message: 'Không thể đặt lại mật khẩu lúc này.' });
  }
};

// GET /api/account/profile — lấy hồ sơ thật của người dùng đang đăng nhập từ MongoDB
exports.getProfile = async (req, res) => {
  try {
    const user = await User.findOne({ id: req.user.id }).select('-password -passwordHistory -twoFactorSecret').lean();
    if (!user) return res.status(404).json({ message: 'Không tìm thấy tài khoản.' });
    return res.json({
      id: user.id,
      name: user.fullName || user.name || '',
      fullName: user.fullName || user.name || '',
      email: user.email,
      phone: user.phone || '',
      address: user.defaultAddress || user.address || '',
      avatar: user.avatar || null,
      role: user.role,
      provider: user.provider || 'email',
      walletBalance: Number(user.walletBalance || 0)
    });
  } catch (err) {
    return res.status(500).json({ message: 'Không thể tải thông tin tài khoản.' });
  }
};

// PUT /api/account/profile — cập nhật hồ sơ cá nhân an toàn (lọc trắng trường, lưu MongoDB thật)
exports.updateProfile = async (req, res) => {
  try {
    const user = await User.findOne({ id: req.user.id });
    if (!user) return res.status(404).json({ message: 'Không tìm thấy tài khoản.' });

    const body = req.body || {};
    const rawName = body.fullName !== undefined ? body.fullName : body.name;
    if (rawName !== undefined) {
      if (typeof rawName !== 'string' || rawName.trim().length < 2 || rawName.trim().length > 100) {
        return res.status(400).json({ message: 'Họ và tên phải từ 2 đến 100 ký tự.' });
      }
      user.fullName = rawName.trim();
      user.name = rawName.trim();
    }

    if (body.phone !== undefined) {
      if (typeof body.phone !== 'string') {
        return res.status(400).json({ message: 'Số điện thoại không hợp lệ.' });
      }
      const cleanPhone = body.phone.trim();
      if (cleanPhone && !/^\d{10}$/.test(cleanPhone)) {
        return res.status(400).json({ message: 'Số điện thoại phải gồm đúng 10 chữ số (VD: 0912345678).' });
      }
      user.phone = cleanPhone;
    }

    const rawAddress = body.address !== undefined ? body.address : body.defaultAddress;
    if (rawAddress !== undefined) {
      if (typeof rawAddress !== 'string' || rawAddress.trim().length > 300) {
        return res.status(400).json({ message: 'Địa chỉ không được vượt quá 300 ký tự.' });
      }
      user.address = rawAddress.trim();
      user.defaultAddress = rawAddress.trim();
    }

    await user.save();

    // Đồng bộ tên hiển thị trên cuộc trò chuyện (nếu có)
    await Conversation.updateOne(
      { customerId: user.id },
      { $set: { customerName: user.fullName || user.name } }
    ).catch(() => {});

    return res.json({
      message: 'Thông tin cá nhân đã được lưu vào hệ thống thành công.',
      user: {
        id: user.id,
        name: user.fullName || user.name || '',
        fullName: user.fullName || user.name || '',
        email: user.email,
        phone: user.phone || '',
        address: user.defaultAddress || user.address || '',
        avatar: user.avatar || null,
        role: user.role,
        provider: user.provider || 'email',
        walletBalance: Number(user.walletBalance || 0)
      }
    });
  } catch (err) {
    return res.status(500).json({ message: 'Không thể cập nhật thông tin cá nhân.' });
  }
};

// POST /api/account/logout — thu hồi phiên JWT ở Backend & xoá cookie
exports.logout = async (req, res) => {
  try {
    if (req.user && req.user.id) {
      await User.findOneAndUpdate(
        { id: req.user.id },
        { $inc: { tokenVersion: 1 } }
      ).catch(() => {});
    }
  } catch {}
  res.clearCookie('token', { ...cookieOptions(req), maxAge: undefined });
  return res.json({ message: 'Đã đăng xuất' });
};
