const User = require('../models/User');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const crypto = require('crypto');
const { verifyTotp } = require('../utils/totp');
const { recordSecurityEvent } = require('../middlewares/securityMiddleware');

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

// Tương đương CreateToken() bên C#: NameIdentifier, userId, Email, Role, FullName
const generateToken = (user) => {
  return jwt.sign(
    { id: user.id, userId: user.id, email: user.email, role: user.role, fullName: user.fullName },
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
      name: user.fullName,
      email: user.email,
      role: user.role,
      ...extraUserFields
    }
  });
};

const verifyPassword = async (plain, stored) => {
  if (!stored) return false;
  if (stored.startsWith('$2')) {
    try {
      return await bcrypt.compare(plain, stored);
    } catch {
      return stored === plain;
    }
  }
  return stored === plain;
};

const escapeRegex = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const findByEmailInsensitive = (email) =>
  User.findOne({ email: { $regex: `^${escapeRegex(email)}$`, $options: 'i' } });

// POST /api/account/register
exports.register = async (req, res) => {
  try {
    const { fullName, email, password, phone, address } = req.body;
    if (typeof email !== 'string' || typeof password !== 'string' || typeof fullName !== 'string' || !email || !password || !fullName) {
      return res.status(400).send('Thông tin đăng ký không hợp lệ');
    }

    const existing = await User.findOne({ email });
    if (existing) return res.status(400).send('Email already exists');

    const user = await User.create({
      id: crypto.randomUUID(),
      fullName,
      name: fullName,
      email,
      password: await bcrypt.hash(password, 11),
      phone: phone || null,
      defaultAddress: address || null,
      address: address || null,
      role: 'customer',
      provider: 'email',
      isActive: true
    });

    return sendAuth(req, res, user);
  } catch (err) {
    return res.status(500).send(err.message);
  }
};

// POST /api/account/login
exports.login = async (req, res) => {
  try {
    const email = typeof req.body.email === 'string' ? req.body.email.trim().toLowerCase() : '';
    const password = typeof req.body.password === 'string' ? req.body.password : '';
    const otpCode = typeof req.body.otpCode === 'string' ? req.body.otpCode.trim() : '';

    const user = email ? await findByEmailInsensitive(email) : null;
    if (!user || !user.password) {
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
      return res.status(401).send('Email hoặc mật khẩu không chính xác.');
    }

    const ok = await verifyPassword(password, user.password);
    if (!ok) {
      recordSecurityEvent({
        eventType: 'LOGIN_FAILED',
        severity: user.role === 'admin' ? 'critical' : 'warning',
        actorId: user.id,
        actorEmail: user.email,
        actorRole: user.role,
        ip: req.ip,
        method: 'POST',
        path: '/api/account/login',
        statusCode: 401,
        message: `Sai mật khẩu đăng nhập tài khoản ${user.email}`
      });
      return res.status(401).send('Email hoặc mật khẩu không chính xác.');
    }

    if (!user.isActive) {
      return res.status(401).send('Tài khoản của bạn đã bị khóa. Vui lòng liên hệ quản trị viên.');
    }

    // Xác thực 2 yếu tố (TOTP 2FA) nếu tài khoản đã bật
    if (user.twoFactorEnabled && user.twoFactorSecret) {
      if (!otpCode) {
        return res.status(200).json({
          requires2FA: true,
          message: 'Vui lòng nhập mã xác thực 2FA (6 chữ số) từ ứng dụng Authenticator.'
        });
      }
      if (!verifyTotp(user.twoFactorSecret, otpCode)) {
        recordSecurityEvent({
          eventType: 'LOGIN_FAILED',
          severity: 'critical',
          actorId: user.id,
          actorEmail: user.email,
          actorRole: user.role,
          ip: req.ip,
          method: 'POST',
          path: '/api/account/login',
          statusCode: 401,
          message: `Nhập sai mã 2FA (OTP) cho tài khoản ${user.email}`
        });
        return res.status(401).json({ message: 'Mã xác thực 2FA không chính xác hoặc đã hết hạn.' });
      }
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
    return res.status(500).send(err.message);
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

    user.password = await bcrypt.hash(newPassword, 11);
    await user.save();
    return res.json({ message: 'Mật khẩu đã được thay đổi thành công.' });
  } catch (err) {
    return res.status(500).json({ message: err.message });
  }
};

// POST /api/account/forgot-password  body: { email } (giữ nguyên hành vi bản C#)
exports.forgotPassword = async (req, res) => {
  try {
    const raw = req.body && req.body.email;
    if (typeof raw !== 'string' || !raw) {
      return res.status(400).json({ message: 'Email không được để trống.' });
    }
    const user = await findByEmailInsensitive(raw.trim().toLowerCase());
    if (!user) return res.status(404).json({ message: 'Email này không tồn tại trong hệ thống.' });

    if (user.provider === 'google') {
      return res.status(400).json({ message: 'Tài khoản này đăng ký qua Google, vui lòng đăng nhập bằng Google.' });
    }

    const tempPassword = 'Velmora' + crypto.randomInt(100, 1000) + '@';
    user.password = await bcrypt.hash(tempPassword, 11);
    await user.save();

    return res.json({
      message: 'Khôi phục mật khẩu thành công!',
      tempPassword,
      hint: `Mật khẩu mới của bạn là: ${tempPassword}. Vui lòng đăng nhập và đổi lại mật khẩu trong trang Cá Nhân.`
    });
  } catch (err) {
    return res.status(500).json({ message: err.message });
  }
};

// POST /api/account/logout — xoá cookie JWT
exports.logout = (req, res) => {
  res.clearCookie('token', { ...cookieOptions(req), maxAge: undefined });
  return res.json({ message: 'Đã đăng xuất' });
};
