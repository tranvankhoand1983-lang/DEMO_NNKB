const bcrypt = require('bcryptjs');
const User = require('../models/User');
const SecurityLog = require('../models/SecurityLog');
const { generateBase32Secret, verifyTotp, buildOtpAuthUrl } = require('../utils/totp');
const { createBackup, listBackups, verifyBackupIntegrity } = require('../utils/backupService');
const { recordSecurityEvent } = require('../middlewares/securityMiddleware');

const STRONG_PASS_REGEX = /^(?=.*[a-z])(?=.*[A-Z])(?=.*\d)(?=.*[^A-Za-z0-9]).{12,}$/;

// GET /api/security/overview (Admin)
exports.getOverview = async (req, res) => {
  try {
    const adminUser = await User.findOne({ id: req.user.id });
    const since24h = new Date(Date.now() - 24 * 60 * 60 * 1000);

    const [totalLogs, critical24h, warning24h, loginFailed24h] = await Promise.all([
      SecurityLog.countDocuments(),
      SecurityLog.countDocuments({ severity: 'critical', createdAt: { $gte: since24h } }),
      SecurityLog.countDocuments({ severity: 'warning', createdAt: { $gte: since24h } }),
      SecurityLog.countDocuments({ eventType: 'LOGIN_FAILED', createdAt: { $gte: since24h } })
    ]);

    const backups = listBackups();
    const isPasswordHashed = Boolean(adminUser?.password && adminUser.password.startsWith('$2'));
    const passwordAgeDays = adminUser?.passwordUpdatedAt
      ? Math.floor((Date.now() - new Date(adminUser.passwordUpdatedAt).getTime()) / (24 * 3600 * 1000))
      : null;

    res.json({
      httpsAndHsts: {
        active: Boolean(req.secure || req.headers['x-forwarded-proto'] === 'https'),
        hstsHeader: 'max-age=31536000; includeSubDomains; preload',
        protocol: req.headers['x-forwarded-proto'] || req.protocol
      },
      protections: {
        helmet: true,
        noSqlInjectionGuard: true,
        xssDeepSanitizer: true,
        rateLimiter: true,
        rbacAndIdorGuard: true,
        httpOnlyCookieJwt: true,
        payosHmacSha256: Boolean(process.env.PAYOS_CHECKSUM_KEY),
        googleOAuthAudienceCheck: Boolean(process.env.GOOGLE_CLIENT_ID)
      },
      adminAccount: {
        email: adminUser?.email || '',
        twoFactorEnabled: Boolean(adminUser?.twoFactorEnabled),
        isPasswordHashed,
        passwordAgeDays,
        needsPasswordRotation: !isPasswordHashed || (passwordAgeDays !== null && passwordAgeDays >= 90)
      },
      monitoring: {
        totalLogs,
        critical24h,
        warning24h,
        loginFailed24h
      },
      backup: {
        count: backups.length,
        lastBackupAt: backups[0]?.createdAt || null,
        lastBackupFile: backups[0]?.fileName || null
      }
    });
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
};

// GET /api/security/logs (Admin)
exports.getLogs = async (req, res) => {
  try {
    const { severity, eventType, limit = 100 } = req.query;
    const filter = {};
    if (severity && ['info', 'warning', 'critical'].includes(severity)) {
      filter.severity = severity;
    }
    if (eventType && typeof eventType === 'string') {
      filter.eventType = eventType;
    }
    const maxLimit = Math.min(200, Math.max(10, Number(limit) || 100));
    const logs = await SecurityLog.find(filter).sort({ createdAt: -1 }).limit(maxLimit).lean();
    res.json(logs);
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
};

// GET /api/security/backups (Admin)
exports.getBackups = async (req, res) => {
  try {
    res.json(listBackups());
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
};

// POST /api/security/backups (Admin)
exports.triggerBackup = async (req, res) => {
  try {
    const info = await createBackup('admin_manual');
    recordSecurityEvent({
      eventType: 'BACKUP_CREATED',
      severity: 'info',
      actorId: req.user.id,
      actorEmail: req.user.email,
      actorRole: req.user.role,
      ip: req.ip,
      method: 'POST',
      path: '/api/security/backups',
      statusCode: 201,
      message: `Tạo bản sao lưu ngoại tuyến ${info.fileName} (${info.totalDocuments} documents, SHA-256)`
    });
    res.status(201).json(info);
  } catch (err) {
    res.status(500).json({ message: 'Không thể tạo bản sao lưu: ' + err.message });
  }
};

// POST /api/security/backups/verify (Admin)
exports.verifyBackup = async (req, res) => {
  try {
    const { fileName } = req.body || {};
    if (!fileName) return res.status(400).json({ message: 'Thiếu tên file sao lưu' });
    const result = verifyBackupIntegrity(fileName);
    res.json(result);
  } catch (err) {
    res.status(400).json({ message: err.message });
  }
};

// POST /api/security/2fa/setup (Admin)
exports.setup2FA = async (req, res) => {
  try {
    const user = await User.findOne({ id: req.user.id });
    if (!user) return res.status(404).json({ message: 'Không tìm thấy tài khoản' });

    const secret = generateBase32Secret();
    user.twoFactorSecret = secret;
    await user.save();

    const otpauthUrl = buildOtpAuthUrl(secret, user.email, 'Velmora Admin');
    const qrImageUrl = `https://api.qrserver.com/v1/create-qr-code/?size=220x220&data=${encodeURIComponent(otpauthUrl)}`;

    res.json({
      secret,
      otpauthUrl,
      qrImageUrl,
      message: 'Quét mã QR bằng Google Authenticator hoặc Microsoft Authenticator, sau đó nhập mã 6 số để kích hoạt.'
    });
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
};

// POST /api/security/2fa/enable (Admin)
exports.enable2FA = async (req, res) => {
  try {
    const { code } = req.body || {};
    const user = await User.findOne({ id: req.user.id });
    if (!user || !user.twoFactorSecret) {
      return res.status(400).json({ message: 'Vui lòng tạo mã QR thiết lập 2FA trước.' });
    }
    if (!verifyTotp(user.twoFactorSecret, code)) {
      return res.status(400).json({ message: 'Mã xác thực 6 số không đúng hoặc đã hết hạn.' });
    }
    user.twoFactorEnabled = true;
    await user.save();

    recordSecurityEvent({
      eventType: '2FA_EVENT',
      severity: 'info',
      actorId: user.id,
      actorEmail: user.email,
      actorRole: user.role,
      ip: req.ip,
      method: 'POST',
      path: '/api/security/2fa/enable',
      statusCode: 200,
      message: 'Đã bật xác thực 2 yếu tố (TOTP 2FA) cho tài khoản quản trị'
    });
    res.json({ message: 'Đã kích hoạt xác thực 2 lớp (2FA) thành công!', twoFactorEnabled: true });
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
};

// POST /api/security/2fa/disable (Admin)
exports.disable2FA = async (req, res) => {
  try {
    const { password } = req.body || {};
    const user = await User.findOne({ id: req.user.id });
    if (!user) return res.status(404).json({ message: 'Không tìm thấy tài khoản' });

    const ok = user.password && user.password.startsWith('$2')
      ? await bcrypt.compare(String(password || ''), user.password)
      : user.password === password;
    if (!ok) return res.status(400).json({ message: 'Mật khẩu hiện tại không đúng.' });

    user.twoFactorEnabled = false;
    user.twoFactorSecret = null;
    await user.save();

    recordSecurityEvent({
      eventType: '2FA_EVENT',
      severity: 'warning',
      actorId: user.id,
      actorEmail: user.email,
      actorRole: user.role,
      ip: req.ip,
      method: 'POST',
      path: '/api/security/2fa/disable',
      statusCode: 200,
      message: 'Đã tắt xác thực 2 yếu tố (2FA) cho tài khoản quản trị'
    });
    res.json({ message: 'Đã tắt xác thực 2 lớp (2FA).', twoFactorEnabled: false });
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
};

// POST /api/security/admin-password (Admin: đặt mật khẩu mạnh >= 12 ký tự & băm bcrypt)
exports.updateStrongAdminPassword = async (req, res) => {
  try {
    const { currentPassword, newPassword } = req.body || {};
    const user = await User.findOne({ id: req.user.id });
    if (!user) return res.status(404).json({ message: 'Không tìm thấy tài khoản' });

    const ok = user.password && user.password.startsWith('$2')
      ? await bcrypt.compare(String(currentPassword || ''), user.password)
      : user.password === currentPassword;
    if (!ok) return res.status(400).json({ message: 'Mật khẩu hiện tại không chính xác.' });

    if (!STRONG_PASS_REGEX.test(String(newPassword || ''))) {
      return res.status(400).json({
        message: 'Mật khẩu quản trị bắt buộc từ 12 ký tự trở lên, gồm chữ hoa, chữ thường, số và ký tự đặc biệt!'
      });
    }

    user.password = await bcrypt.hash(newPassword, 12);
    user.passwordUpdatedAt = new Date();
    await user.save();

    recordSecurityEvent({
      eventType: 'PASSWORD_CHANGED',
      severity: 'info',
      actorId: user.id,
      actorEmail: user.email,
      actorRole: user.role,
      ip: req.ip,
      method: 'POST',
      path: '/api/security/admin-password',
      statusCode: 200,
      message: 'Admin cập nhật mật khẩu mạnh (>= 12 ký tự, mã hóa Bcrypt cost 12)'
    });
    res.json({ message: 'Đã cập nhật mật khẩu quản trị chuẩn mạnh thành công!' });
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
};
