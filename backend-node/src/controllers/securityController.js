const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const QRCode = require('qrcode');
const User = require('../models/User');
const SecurityLog = require('../models/SecurityLog');
const { generateBase32Secret, verifyTotp, buildOtpAuthUrl } = require('../utils/totp');
const { createBackup, listBackups, verifyBackupIntegrity } = require('../utils/backupService');
const { recordSecurityEvent } = require('../middlewares/securityMiddleware');
const {
  ADMIN_PASSWORD_MAX_AGE_DAYS,
  MAX_PASSWORD_HISTORY,
  validateAdminPassword,
  checkPasswordSimilarity,
  buildPasswordHistoryEntry,
  checkAgainstPasswordHistory,
  getAdminPasswordRotationStatus
} = require('../utils/passwordPolicy');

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
    const rotation = getAdminPasswordRotationStatus(adminUser);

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
        googleOAuthAudienceCheck: Boolean(process.env.GOOGLE_CLIENT_ID),
        perAccountTempLockout: true,
        localQr2FA: true
      },
      adminAccount: {
        email: adminUser?.email || '',
        twoFactorEnabled: Boolean(adminUser?.twoFactorEnabled),
        isPasswordHashed,
        passwordAgeDays: rotation.passwordAgeDays,
        maxPasswordAgeDays: ADMIN_PASSWORD_MAX_AGE_DAYS,
        daysUntilRotation: rotation.daysRemaining,
        lastPasswordChangedAt: rotation.lastChangedAt,
        needsPasswordRotation: !isPasswordHashed || rotation.expired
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

// GET /api/security/backups/:fileName/download (Admin - tải bản sao lưu ngoại tuyến về máy)
exports.downloadBackup = async (req, res) => {
  try {
    const path = require('path');
    const fs = require('fs');
    const { BACKUPS_DIR } = require('../utils/backupService');
    const safeName = path.basename(String(req.params.fileName || ''));
    if (!/^backup-[A-Za-z0-9_-]+\.json$/.test(safeName)) {
      return res.status(400).json({ message: 'Tên file sao lưu không hợp lệ.' });
    }
    const filePath = path.join(BACKUPS_DIR, safeName);
    if (!fs.existsSync(filePath)) {
      return res.status(404).json({ message: 'File sao lưu không tồn tại.' });
    }
    recordSecurityEvent({
      eventType: 'BACKUP_DOWNLOADED',
      severity: 'info',
      actorId: req.user.id,
      actorEmail: req.user.email,
      actorRole: req.user.role,
      ip: req.ip,
      method: 'GET',
      path: `/api/security/backups/${safeName}/download`,
      statusCode: 200,
      message: `Admin tải bản sao lưu ngoại tuyến ${safeName} về máy cá nhân`
    });
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="${safeName}"`);
    return res.sendFile(filePath);
  } catch (err) {
    return res.status(500).json({ message: err.message });
  }
};

// POST /api/security/2fa/setup (Admin) — Sinh mã QR TOTP trực tiếp tại Backend (KHÔNG gửi secret ra bên thứ 3)
exports.setup2FA = async (req, res) => {
  try {
    const user = await User.findOne({ id: req.user.id });
    if (!user) return res.status(404).json({ message: 'Không tìm thấy tài khoản' });
    if (user.twoFactorEnabled) {
      return res.status(400).json({ message: 'Tài khoản quản trị đã kích hoạt 2FA. Vui lòng tắt 2FA trước khi thiết lập mã mới.' });
    }

    const secret = generateBase32Secret();
    user.twoFactorSecret = secret;
    await user.save();

    const otpauthUrl = buildOtpAuthUrl(secret, user.email, 'Velmora Admin');
    const qrImageUrl = await QRCode.toDataURL(otpauthUrl, {
      width: 220,
      margin: 2,
      errorCorrectionLevel: 'M'
    });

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

// POST /api/security/admin-password (Admin: đặt mật khẩu mạnh >= 12 ký tự, không sát mật khẩu cũ, chu kỳ 30 ngày)
exports.updateStrongAdminPassword = async (req, res) => {
  try {
    const { currentPassword, newPassword } = req.body || {};
    const user = await User.findOne({ id: req.user.id });
    if (!user) return res.status(404).json({ message: 'Không tìm thấy tài khoản' });

    const ok = user.password && user.password.startsWith('$2')
      ? await bcrypt.compare(String(currentPassword || ''), user.password)
      : user.password === currentPassword;
    if (!ok) return res.status(400).json({ message: 'Mật khẩu hiện tại không chính xác.' });

    const pwCheck = validateAdminPassword(String(newPassword || ''));
    if (!pwCheck.valid) {
      return res.status(400).json({ message: pwCheck.message });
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
        path: '/api/security/admin-password',
        statusCode: 400,
        message: `Admin cập nhật mật khẩu quá sát mật khẩu cũ: ${directSim.reason}`
      });
      return res.status(400).json({ message: directSim.reason });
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
        path: '/api/security/admin-password',
        statusCode: 400,
        message: `Admin cập nhật mật khẩu quá sát lịch sử mật khẩu cũ: ${histSim.reason}`
      });
      return res.status(400).json({ message: histSim.reason });
    }

    const oldEntry = await buildPasswordHistoryEntry(currentPassword, user.password);
    user.passwordHistory = [oldEntry, ...(Array.isArray(user.passwordHistory) ? user.passwordHistory : [])].slice(
      0,
      MAX_PASSWORD_HISTORY
    );
    user.password = await bcrypt.hash(newPassword, 12);
    user.passwordUpdatedAt = new Date();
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
      path: '/api/security/admin-password',
      statusCode: 200,
      message: 'Admin cập nhật mật khẩu mạnh (>= 12 ký tự, khác biệt mật khẩu cũ, chu kỳ 30 ngày, thu hồi phiên cũ)'
    });
    const newToken = jwt.sign(
      { id: user.id, userId: user.id, email: user.email, role: user.role, fullName: user.fullName, tv: user.tokenVersion },
      process.env.JWT_SECRET,
      { expiresIn: process.env.JWT_EXPIRES_IN || '7d' }
    );
    const isHttps = Boolean(req?.secure || req?.headers?.['x-forwarded-proto'] === 'https' || process.env.NODE_ENV === 'production');
    res.cookie('token', newToken, {
      httpOnly: true,
      secure: isHttps,
      sameSite: isHttps ? 'none' : 'lax',
      maxAge: 7 * 24 * 3600 * 1000,
      path: '/'
    });
    res.json({
      message: 'Đã cập nhật mật khẩu quản trị chuẩn mạnh thành công! Chu kỳ đổi định kỳ 30 ngày đã được làm mới.',
      token: newToken
    });
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
};
