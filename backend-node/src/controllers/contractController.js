const crypto = require('crypto');
const bcrypt = require('bcryptjs');
const Contract = require('../models/Contract');
const ContractTemplate = require('../models/ContractTemplate');
const ContractAuditLog = require('../models/ContractAuditLog');
const Order = require('../models/Order');
const User = require('../models/User');
const { verifyTotp } = require('../utils/totp');
const { recordSecurityEvent } = require('../middlewares/securityMiddleware');
const { sendTrackedEmail, getFrontendBaseUrl } = require('../utils/emailService');
const {
  sha256Hex,
  timingSafeHexEqual,
  computeContractIntegrity,
  computeAddendumIntegrity,
  verifyContractFullIntegrity
} = require('../utils/contractCrypto');
const { generateContractPdfBuffer } = require('../utils/contractPdfService');
const {
  CONTRACT_EXPIRY_DAYS,
  ensureDefaultTemplate,
  appendContractAudit,
  autoCreateContractForPaidOrder,
  expireOverdueContracts,
  emitContractNotification
} = require('../utils/contractService');

const OTP_TTL_MS = 5 * 60 * 1000; // 5 phút
const OTP_COOLDOWN_MS = 60 * 1000; // 60 giây giữa 2 lần gửi OTP
const OTP_MAX_ATTEMPTS = 5;
const OTP_MAX_REQUESTS_PER_HOUR = 5;

const isAdmin = (user) => String(user?.role || '').toLowerCase() === 'admin';
const escapeRegex = (s = '') => String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const escapeHtml = (s = '') =>
  String(s)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
const getUa = (req) => String(req.headers['user-agent'] || '').slice(0, 220);

// Kiểm soát truy cập chống IDOR/BOLA trên mọi request liên quan hợp đồng
const assertContractAccess = async (contract, req, res) => {
  if (!contract) {
    res.status(404).json({ message: 'Không tìm thấy hợp đồng điện tử.' });
    return false;
  }
  if (isAdmin(req.user) || String(contract.customerId) === String(req.user.id)) {
    return true;
  }
  recordSecurityEvent({
    eventType: 'CONTRACT_IDOR_ATTEMPT',
    severity: 'critical',
    actorId: req.user?.id || null,
    actorEmail: req.user?.email || null,
    actorRole: req.user?.role || null,
    ip: req.ip,
    method: req.method,
    path: req.originalUrl,
    statusCode: 403,
    message: `Chặn truy cập trái phép hợp đồng ${contract.contractCode} thuộc khách khác (chống IDOR)`
  });
  await appendContractAudit({
    contractId: contract.id,
    contractCode: contract.contractCode,
    action: 'UNAUTHORIZED_ACCESS',
    actorId: req.user?.id || null,
    actorEmail: req.user?.email || null,
    actorRole: req.user?.role || 'customer',
    ip: req.ip,
    userAgent: getUa(req),
    details: { attemptedPath: req.originalUrl, method: req.method }
  }).catch(() => {});
  res.status(403).json({ message: 'Bạn không có quyền truy cập hợp đồng này.' });
  return false;
};

// GET /api/contracts/my-contracts (Customer / Authenticated user)
exports.getMyContracts = async (req, res) => {
  try {
    await expireOverdueContracts().catch(() => {});
    const contracts = await Contract.find({ customerId: req.user.id })
      .sort({ createdAt: -1 })
      .lean();
    return res.json(contracts);
  } catch (err) {
    return res.status(500).json({ message: 'Không thể tải danh sách hợp đồng của bạn.' });
  }
};

// GET /api/contracts/by-order/:orderId (Owner or Admin)
exports.getContractByOrderId = async (req, res) => {
  try {
    await expireOverdueContracts().catch(() => {});
    const orderId = String(req.params.orderId || '').trim();
    const contract = await Contract.findOne({ orderId }).lean();
    if (!contract) {
      return res.status(404).json({ message: 'Đơn hàng này chưa có hợp đồng điện tử (chỉ tạo sau khi thanh toán thành công).' });
    }
    const ok = await assertContractAccess(contract, req, res);
    if (!ok) return;
    return res.json(contract);
  } catch (err) {
    return res.status(500).json({ message: 'Không thể tra cứu hợp đồng theo đơn hàng.' });
  }
};

// GET /api/contracts (Admin: tra cứu, tìm kiếm, lọc theo trạng thái)
exports.getAllContracts = async (req, res) => {
  try {
    await expireOverdueContracts().catch(() => {});
    const { search, status } = req.query;
    const query = {};
    if (status && typeof status === 'string' && status !== 'all') {
      const allowed = ['Draft', 'PendingCustomer', 'PendingAdmin', 'Signed', 'Rejected', 'Cancelled', 'Expired'];
      if (allowed.includes(status)) query.status = status;
    }
    if (search && typeof search === 'string' && search.trim()) {
      const rx = { $regex: escapeRegex(search.trim()), $options: 'i' };
      query.$or = [
        { contractCode: rx },
        { orderId: rx },
        { customerName: rx },
        { customerEmail: rx }
      ];
    }
    const [contracts, allStatusDocs] = await Promise.all([
      Contract.find(query).sort({ createdAt: -1 }).lean(),
      Contract.find({}, { status: 1 }).lean()
    ]);
    const stats = {
      total: allStatusDocs.length,
      pendingCustomer: allStatusDocs.filter((c) => c.status === 'PendingCustomer').length,
      pendingAdmin: allStatusDocs.filter((c) => c.status === 'PendingAdmin').length,
      signed: allStatusDocs.filter((c) => c.status === 'Signed').length,
      rejected: allStatusDocs.filter((c) => c.status === 'Rejected').length,
      cancelled: allStatusDocs.filter((c) => c.status === 'Cancelled').length,
      expired: allStatusDocs.filter((c) => c.status === 'Expired').length
    };
    return res.json({ contracts, stats });
  } catch (err) {
    return res.status(500).json({ message: 'Không thể tải danh sách hợp đồng quản trị.' });
  }
};

// GET /api/contracts/:id (Owner or Admin)
exports.getContractById = async (req, res) => {
  try {
    await expireOverdueContracts().catch(() => {});
    const idOrCode = String(req.params.id || '').trim();
    const contract = await Contract.findOne({ $or: [{ id: idOrCode }, { contractCode: idOrCode }] }).lean();
    const ok = await assertContractAccess(contract, req, res);
    if (!ok) return;

    await appendContractAudit({
      contractId: contract.id,
      contractCode: contract.contractCode,
      action: 'VIEWED',
      actorId: req.user.id,
      actorEmail: req.user.email,
      actorRole: req.user.role,
      ip: req.ip,
      userAgent: getUa(req)
    }).catch(() => {});

    return res.json(contract);
  } catch (err) {
    return res.status(500).json({ message: 'Không thể tải chi tiết hợp đồng.' });
  }
};

// POST /api/contracts/from-order/:orderId (Admin tạo bổ sung cho đơn cũ ĐÃ THANH TOÁN THÀNH CÔNG)
exports.createContractFromOrderAdmin = async (req, res) => {
  try {
    const orderId = String(req.params.orderId || '').trim();
    const order = await Order.findOne({ id: orderId });
    if (!order) {
      return res.status(404).json({ message: 'Không tìm thấy đơn hàng.' });
    }
    if (String(order.paymentStatus || '').toLowerCase() !== 'paid') {
      return res.status(400).json({
        message: 'Chỉ được phép tạo hợp đồng điện tử sau khi đơn hàng đã được xác nhận thanh toán thành công (Paid).'
      });
    }
    if (!order.userId || order.userId === 'guest') {
      return res.status(400).json({
        message: 'Không thể tạo hợp đồng điện tử cho đơn hàng khách vãng lai chưa đăng nhập.'
      });
    }

    const result = await autoCreateContractForPaidOrder(order, {
      triggeredBy: req.user.id,
      actorEmail: req.user.email,
      ip: req.ip,
      userAgent: getUa(req)
    });

    if (result.skipped && result.contract) {
      return res.status(200).json({
        message: 'Đơn hàng này đã có hợp đồng điện tử trước đó.',
        alreadyExists: true,
        contract: result.contract
      });
    }
    if (result.skipped) {
      return res.status(400).json({ message: `Không thể tạo hợp đồng (${result.reason}).` });
    }
    return res.status(201).json({
      message: `Đã tạo hợp đồng điện tử ${result.contract.contractCode} thành công.`,
      contract: result.contract
    });
  } catch (err) {
    return res.status(500).json({ message: 'Có lỗi hệ thống khi tạo hợp đồng từ đơn hàng.' });
  }
};

// POST /api/contracts/:id/request-otp (Chỉ chính chủ Khách hàng mới được yêu cầu OTP ký)
exports.requestCustomerOtp = async (req, res) => {
  try {
    await expireOverdueContracts().catch(() => {});
    const idOrCode = String(req.params.id || '').trim();
    const contract = await Contract.findOne({ $or: [{ id: idOrCode }, { contractCode: idOrCode }] }).select('+signingOtp');
    if (!contract) return res.status(404).json({ message: 'Không tìm thấy hợp đồng.' });

    // Không cho phép bất kỳ ai (kể cả Admin) yêu cầu OTP ký thay khách hàng
    if (String(contract.customerId) !== String(req.user.id)) {
      recordSecurityEvent({
        eventType: 'CONTRACT_IDOR_ATTEMPT',
        severity: 'critical',
        actorId: req.user.id,
        actorEmail: req.user.email,
        actorRole: req.user.role,
        ip: req.ip,
        method: 'POST',
        path: req.originalUrl,
        statusCode: 403,
        message: `Chặn yêu cầu OTP ký thay khách hàng trên hợp đồng ${contract.contractCode}`
      });
      return res.status(403).json({ message: 'Chỉ chủ sở hữu hợp đồng mới có quyền yêu cầu mã OTP xác nhận.' });
    }

    if (contract.status !== 'PendingCustomer') {
      return res.status(400).json({
        message: `Hợp đồng hiện đang ở trạng thái "${contract.status}", không thể gửi OTP xác nhận.`
      });
    }

    const now = new Date();
    if (contract.expiresAt && contract.expiresAt <= now) {
      contract.status = 'Expired';
      await contract.save();
      return res.status(400).json({ message: 'Hợp đồng đã quá thời hạn xác nhận.' });
    }

    const prevOtp = contract.signingOtp || {};
    if (prevOtp.sentAt && now.getTime() - new Date(prevOtp.sentAt).getTime() < OTP_COOLDOWN_MS) {
      const waitSec = Math.ceil((OTP_COOLDOWN_MS - (now.getTime() - new Date(prevOtp.sentAt).getTime())) / 1000);
      return res.status(429).json({
        message: `Vui lòng đợi ${waitSec} giây trước khi yêu cầu gửi lại mã OTP.`
      });
    }

    const hourMs = 60 * 60 * 1000;
    const withinHour = prevOtp.windowStartAt && now.getTime() - new Date(prevOtp.windowStartAt).getTime() < hourMs;
    const nextReqCount = withinHour ? Number(prevOtp.requestCountWindow || 0) + 1 : 1;
    if (nextReqCount > OTP_MAX_REQUESTS_PER_HOUR) {
      return res.status(429).json({
        message: 'Bạn đã yêu cầu gửi mã OTP quá 5 lần trong 1 giờ cho hợp đồng này. Vui lòng thử lại sau.'
      });
    }

    const otpPlain = String(crypto.randomInt(100000, 1000000));
    const otpHash = sha256Hex(`${contract.id}:${contract.currentVersion}:${otpPlain}`);

    contract.signingOtp = {
      codeHash: otpHash,
      expiresAt: new Date(now.getTime() + OTP_TTL_MS),
      attempts: 0,
      sentAt: now,
      windowStartAt: withinHour ? prevOtp.windowStartAt : now,
      requestCountWindow: nextReqCount,
      versionBound: contract.currentVersion
    };
    await contract.save();

    await appendContractAudit({
      contractId: contract.id,
      contractCode: contract.contractCode,
      action: 'OTP_REQUESTED',
      actorId: req.user.id,
      actorEmail: req.user.email,
      actorRole: req.user.role,
      ip: req.ip,
      userAgent: getUa(req),
      details: { version: contract.currentVersion, emailSentTo: contract.customerEmail }
    });

    const emailRes = await sendTrackedEmail({
      recipientEmail: contract.customerEmail,
      recipientUserId: contract.customerId,
      emailType: 'contract_signing_otp',
      subject: `VELMORA - Mã OTP xác nhận Hợp đồng ${contract.contractCode}`,
      htmlBody: `
        <div style="font-family:Segoe UI,Arial,sans-serif;max-width:560px;margin:0 auto;border:1px solid #e4dacb;border-radius:8px;overflow:hidden;">
          <div style="background:#1c1b19;color:#f5ecd8;padding:18px 24px;text-align:center;">
            <div style="letter-spacing:4px;font-size:18px;font-weight:700;">VELMORA E-CONTRACT</div>
          </div>
          <div style="padding:24px;color:#333;font-size:14px;line-height:1.6;">
            <p>Xin chào <strong>${escapeHtml(contract.customerName)}</strong>,</p>
            <p>Mã OTP xác nhận điện tử cho <strong>Hợp đồng ${escapeHtml(contract.contractCode)}</strong> (Phiên bản v${contract.currentVersion} — Đơn hàng ${escapeHtml(contract.orderId)}) của bạn là:</p>
            <div style="text-align:center;margin:20px 0;">
              <span style="display:inline-block;font-size:28px;font-weight:700;letter-spacing:8px;background:#faf7f2;border:1px solid #c9a96e;padding:12px 24px;border-radius:6px;color:#1c1b19;">${otpPlain}</span>
            </div>
            <p style="font-size:13px;color:#666;">• Mã chỉ sử dụng <strong>một lần</strong> và có hiệu lực trong <strong>5 phút</strong>.<br/>• Tuyệt đối không chia sẻ mã này cho bất kỳ ai.<br/>• Mã băm nội dung hợp đồng (SHA-256): <code>${contract.contentHashSha256.slice(0, 24)}...</code></p>
          </div>
        </div>
      `,
      textBody: `Ma OTP xac nhan Hop dong ${contract.contractCode} (v${contract.currentVersion}) cua ban la: ${otpPlain}. Hieu luc 5 phut, chi dung 1 lan.`,
      referenceId: contract.id,
      eventKey: `email:contract_otp:${contract.id}:${now.getTime()}`
    });

    return res.json({
      message: `Đã gửi mã OTP 6 chữ số đến email ${contract.customerEmail}. Mã có hiệu lực trong 5 phút.`,
      expiresInSeconds: Math.floor(OTP_TTL_MS / 1000),
      emailStatus: emailRes?.status || 'sent'
    });
  } catch (err) {
    return res.status(500).json({ message: 'Không thể gửi mã OTP xác nhận lúc này.' });
  }
};

// POST /api/contracts/:id/customer-sign (Chính chủ Khách hàng xác nhận bằng Email OTP + Atomic Race Guard)
exports.customerSignContract = async (req, res) => {
  try {
    await expireOverdueContracts().catch(() => {});
    const idOrCode = String(req.params.id || '').trim();
    const otpCode = typeof req.body?.otpCode === 'string' ? req.body.otpCode.trim() : '';
    const consentAccepted = req.body?.consentAccepted === true;
    const expectedVersion = req.body?.expectedVersion !== undefined ? Number(req.body.expectedVersion) : null;

    if (!consentAccepted) {
      return res.status(400).json({ message: 'Vui lòng đánh dấu xác nhận đã đọc và đồng ý toàn bộ điều khoản hợp đồng.' });
    }
    if (!/^\d{6}$/.test(otpCode)) {
      return res.status(400).json({ message: 'Mã OTP xác nhận phải gồm đúng 6 chữ số.' });
    }

    const contract = await Contract.findOne({ $or: [{ id: idOrCode }, { contractCode: idOrCode }] }).select('+signingOtp');
    if (!contract) return res.status(404).json({ message: 'Không tìm thấy hợp đồng.' });

    if (String(contract.customerId) !== String(req.user.id)) {
      recordSecurityEvent({
        eventType: 'CONTRACT_IDOR_ATTEMPT',
        severity: 'critical',
        actorId: req.user.id,
        actorEmail: req.user.email,
        actorRole: req.user.role,
        ip: req.ip,
        method: 'POST',
        path: req.originalUrl,
        statusCode: 403,
        message: `Chặn hành vi ký thay khách hàng trên hợp đồng ${contract.contractCode}`
      });
      return res.status(403).json({ message: 'Không được phép xác nhận hợp đồng thay người khác.' });
    }

    if (contract.status !== 'PendingCustomer') {
      return res.status(400).json({
        message: `Hợp đồng hiện ở trạng thái "${contract.status}", không thể thực hiện xác nhận phía khách hàng.`
      });
    }

    const now = new Date();
    if (contract.expiresAt && contract.expiresAt <= now) {
      contract.status = 'Expired';
      contract.signingOtp = null;
      await contract.save();
      return res.status(400).json({ message: 'Hợp đồng đã quá hạn xác nhận.' });
    }

    if (expectedVersion !== null && expectedVersion !== Number(contract.currentVersion)) {
      return res.status(409).json({
        message: 'Phiên bản hợp đồng đã thay đổi. Vui lòng tải lại nội dung hợp đồng mới nhất trước khi xác nhận.'
      });
    }

    const otpObj = contract.signingOtp;
    if (!otpObj || !otpObj.codeHash || !otpObj.expiresAt) {
      return res.status(400).json({ message: 'Bạn chưa yêu cầu mã OTP hoặc mã OTP đã bị hủy. Vui lòng bấm Gửi mã OTP.' });
    }
    if (Number(otpObj.versionBound) !== Number(contract.currentVersion)) {
      return res.status(400).json({ message: 'Mã OTP thuộc phiên bản hợp đồng cũ. Vui lòng yêu cầu mã OTP mới.' });
    }
    if (new Date(otpObj.expiresAt) <= now) {
      return res.status(400).json({ message: 'Mã OTP đã hết hạn (5 phút). Vui lòng yêu cầu mã OTP mới.' });
    }
    if (Number(otpObj.attempts || 0) >= OTP_MAX_ATTEMPTS) {
      return res.status(429).json({ message: 'Bạn đã nhập sai mã OTP quá 5 lần. Vui lòng yêu cầu mã OTP mới.' });
    }

    const providedHash = sha256Hex(`${contract.id}:${contract.currentVersion}:${otpCode}`);
    if (!timingSafeHexEqual(providedHash, otpObj.codeHash)) {
      const nextAttempts = Number(otpObj.attempts || 0) + 1;
      const updateOtp = nextAttempts >= OTP_MAX_ATTEMPTS
        ? { signingOtp: null }
        : { 'signingOtp.attempts': nextAttempts };
      await Contract.updateOne({ id: contract.id }, { $set: updateOtp });

      recordSecurityEvent({
        eventType: 'CONTRACT_OTP_FAILED',
        severity: 'warning',
        actorId: req.user.id,
        actorEmail: req.user.email,
        actorRole: req.user.role,
        ip: req.ip,
        method: 'POST',
        path: req.originalUrl,
        statusCode: 400,
        message: `Nhập sai mã OTP ký hợp đồng ${contract.contractCode} (lần ${nextAttempts}/${OTP_MAX_ATTEMPTS})`
      });
      await appendContractAudit({
        contractId: contract.id,
        contractCode: contract.contractCode,
        action: 'OTP_FAILED',
        actorId: req.user.id,
        actorEmail: req.user.email,
        actorRole: req.user.role,
        ip: req.ip,
        userAgent: getUa(req),
        details: { attempts: nextAttempts }
      });

      return res.status(400).json({
        message:
          nextAttempts >= OTP_MAX_ATTEMPTS
            ? 'Nhập sai mã OTP 5 lần liên tiếp — mã OTP hiện tại đã bị vô hiệu hóa. Vui lòng yêu cầu mã OTP mới.'
            : `Mã OTP không chính xác (còn ${OTP_MAX_ATTEMPTS - nextAttempts} lần thử).`
      });
    }

    const custSig = {
      role: 'customer',
      actorId: req.user.id,
      actorName: req.user.fullName || req.user.name || contract.customerName,
      actorEmail: req.user.email,
      method: 'EMAIL_OTP',
      versionNumber: contract.currentVersion,
      contentHashAtSign: contract.contentHashSha256,
      consentAccepted: true,
      signedAt: now,
      ip: req.ip || '',
      userAgent: getUa(req),
      digitalSignatureMeta: null
    };

    const plainContract = contract.toObject();
    const nextSignatures = [...(plainContract.signatures || []).filter((s) => s.role !== 'customer'), custSig];
    const nextIntegrity = computeContractIntegrity({
      contractCode: plainContract.contractCode,
      orderId: plainContract.orderId,
      customerId: plainContract.customerId,
      currentVersion: plainContract.currentVersion,
      snapshot: plainContract.snapshot,
      signatures: nextSignatures
    });

    // Cập nhật có điều kiện nguyên tử để CHỐNG Race Condition & CHỐNG dùng lại OTP đồng thời
    const updated = await Contract.findOneAndUpdate(
      {
        id: contract.id,
        status: 'PendingCustomer',
        currentVersion: contract.currentVersion,
        'signingOtp.codeHash': otpObj.codeHash
      },
      {
        $set: {
          status: 'PendingAdmin',
          signatures: nextSignatures,
          contentHashSha256: nextIntegrity.contentHashSha256,
          integritySeal: nextIntegrity.integritySeal,
          sealedAt: now,
          signingOtp: null
        }
      },
      { new: true }
    );

    if (!updated) {
      return res.status(409).json({ message: 'Hợp đồng vừa được xử lý bởi yêu cầu khác. Vui lòng tải lại trang.' });
    }

    await appendContractAudit({
      contractId: updated.id,
      contractCode: updated.contractCode,
      action: 'CUSTOMER_SIGNED',
      actorId: req.user.id,
      actorEmail: req.user.email,
      actorRole: req.user.role,
      ip: req.ip,
      userAgent: getUa(req),
      beforeStatus: 'PendingCustomer',
      afterStatus: 'PendingAdmin',
      details: {
        version: updated.currentVersion,
        method: 'EMAIL_OTP',
        contentHashSha256: updated.contentHashSha256
      }
    });

    await emitContractNotification({
      recipientId: 'store',
      recipientRole: 'admin',
      title: `Khách đã xác nhận hợp đồng ${updated.contractCode}`,
      message: `${custSig.actorName} đã hoàn tất xác nhận OTP cho hợp đồng ${updated.contractCode} (đơn ${updated.orderId}). Vui lòng kiểm tra và ký đại diện VELMORA.`,
      link: `/admin/contracts?code=${encodeURIComponent(updated.contractCode)}`,
      eventKey: `contract_cust_signed:${updated.id}:v${updated.currentVersion}`
    });

    return res.json({
      message: 'Xác nhận hợp đồng phía khách hàng thành công! Hợp đồng đang chờ đại diện VELMORA ký hoàn tất.',
      contract: updated
    });
  } catch (err) {
    console.error('[Customer Sign Error]:', err);
    return res.status(500).json({ message: 'Có lỗi hệ thống khi xác nhận hợp đồng.' });
  }
};

// POST /api/contracts/:id/reject (Chính chủ Khách hàng từ chối khi còn ở PendingCustomer)
exports.customerRejectContract = async (req, res) => {
  try {
    const idOrCode = String(req.params.id || '').trim();
    const reason = typeof req.body?.reason === 'string' ? req.body.reason.trim() : '';
    if (reason.length < 5 || reason.length > 500) {
      return res.status(400).json({ message: 'Vui lòng nhập lý do từ chối rõ ràng (từ 5 đến 500 ký tự).' });
    }

    const contract = await Contract.findOne({ $or: [{ id: idOrCode }, { contractCode: idOrCode }] });
    if (!contract) return res.status(404).json({ message: 'Không tìm thấy hợp đồng.' });
    if (String(contract.customerId) !== String(req.user.id)) {
      return res.status(403).json({ message: 'Bạn không có quyền từ chối hợp đồng của người khác.' });
    }
    if (contract.status !== 'PendingCustomer') {
      return res.status(400).json({ message: 'Chỉ có thể từ chối khi hợp đồng đang chờ khách hàng xác nhận.' });
    }

    const now = new Date();
    const updated = await Contract.findOneAndUpdate(
      { id: contract.id, status: 'PendingCustomer' },
      {
        $set: {
          status: 'Rejected',
          rejectedReason: reason,
          rejectedAt: now,
          rejectedBy: req.user.id,
          signingOtp: null
        }
      },
      { new: true }
    );
    if (!updated) return res.status(409).json({ message: 'Trạng thái hợp đồng vừa thay đổi. Vui lòng tải lại.' });

    await appendContractAudit({
      contractId: updated.id,
      contractCode: updated.contractCode,
      action: 'CUSTOMER_REJECTED',
      actorId: req.user.id,
      actorEmail: req.user.email,
      actorRole: req.user.role,
      ip: req.ip,
      userAgent: getUa(req),
      beforeStatus: 'PendingCustomer',
      afterStatus: 'Rejected',
      details: { reason }
    });

    await emitContractNotification({
      recipientId: 'store',
      recipientRole: 'admin',
      title: `Khách từ chối hợp đồng ${updated.contractCode}`,
      message: `Lý do: ${reason}. Admin có thể kiểm tra và phát hành lại phiên bản hợp đồng mới.`,
      link: `/admin/contracts?code=${encodeURIComponent(updated.contractCode)}`,
      eventKey: `contract_rejected:${updated.id}:v${updated.currentVersion}`
    });

    return res.json({ message: 'Đã ghi nhận yêu cầu từ chối hợp đồng và thông báo cho cửa hàng.', contract: updated });
  } catch (err) {
    return res.status(500).json({ message: 'Không thể xử lý yêu cầu từ chối hợp đồng.' });
  }
};

// POST /api/contracts/:id/admin-sign (Admin xác nhận đại diện VELMORA bằng 2FA TOTP hoặc xác thực lại mật khẩu)
exports.adminSignContract = async (req, res) => {
  try {
    const idOrCode = String(req.params.id || '').trim();
    const otpCode = typeof req.body?.otpCode === 'string' ? req.body.otpCode.trim() : '';
    const confirmPassword = typeof req.body?.confirmPassword === 'string' ? req.body.confirmPassword : '';
    const expectedVersion = req.body?.expectedVersion !== undefined ? Number(req.body.expectedVersion) : null;

    const contract = await Contract.findOne({ $or: [{ id: idOrCode }, { contractCode: idOrCode }] });
    if (!contract) return res.status(404).json({ message: 'Không tìm thấy hợp đồng.' });

    if (contract.status !== 'PendingAdmin') {
      return res.status(400).json({
        message: 'Chỉ được phép ký đại diện cửa hàng khi khách hàng đã hoàn tất xác nhận (trạng thái PendingAdmin).'
      });
    }
    if (expectedVersion !== null && expectedVersion !== Number(contract.currentVersion)) {
      return res.status(409).json({ message: 'Phiên bản hợp đồng đã thay đổi. Vui lòng tải lại trước khi ký.' });
    }

    // Xác thực tăng cường (Step-up Auth) cho Admin trước khi ký hợp đồng
    const adminUser = await User.findOne({ id: req.user.id });
    if (!adminUser || !adminUser.isActive) {
      return res.status(401).json({ message: 'Tài khoản quản trị không hợp lệ.' });
    }

    let signMethod = 'ADMIN_REAUTH_PASSWORD';
    if (adminUser.twoFactorEnabled && adminUser.twoFactorSecret) {
      if (!verifyTotp(adminUser.twoFactorSecret, otpCode)) {
        recordSecurityEvent({
          eventType: 'CONTRACT_ADMIN_AUTH_FAILED',
          severity: 'critical',
          actorId: adminUser.id,
          actorEmail: adminUser.email,
          actorRole: adminUser.role,
          ip: req.ip,
          method: 'POST',
          path: req.originalUrl,
          statusCode: 401,
          message: `Admin nhập sai mã 2FA khi ký hợp đồng ${contract.contractCode}`
        });
        return res.status(401).json({
          requiresAdmin2FA: true,
          message: 'Mã xác thực 2FA (6 chữ số từ Authenticator) không chính xác hoặc đã hết hạn.'
        });
      }
      signMethod = 'ADMIN_2FA_TOTP';
    } else {
      if (!confirmPassword || !adminUser.password || !String(adminUser.password).startsWith('$2')) {
        return res.status(401).json({
          requiresAdminPassword: true,
          message: 'Vui lòng nhập lại mật khẩu quản trị hiện tại để xác thực hành động ký hợp đồng.'
        });
      }
      const pwOk = await bcrypt.compare(confirmPassword, adminUser.password);
      if (!pwOk) {
        recordSecurityEvent({
          eventType: 'CONTRACT_ADMIN_AUTH_FAILED',
          severity: 'critical',
          actorId: adminUser.id,
          actorEmail: adminUser.email,
          actorRole: adminUser.role,
          ip: req.ip,
          method: 'POST',
          path: req.originalUrl,
          statusCode: 401,
          message: `Admin nhập sai mật khẩu xác thực lại khi ký hợp đồng ${contract.contractCode}`
        });
        return res.status(401).json({
          requiresAdminPassword: true,
          message: 'Mật khẩu xác thực quản trị không chính xác.'
        });
      }
    }

    const now = new Date();
    const adminSig = {
      role: 'admin',
      actorId: adminUser.id,
      actorName: adminUser.fullName || adminUser.name || 'Admin VELMORA',
      actorEmail: adminUser.email,
      method: signMethod,
      versionNumber: contract.currentVersion,
      contentHashAtSign: contract.contentHashSha256,
      consentAccepted: true,
      signedAt: now,
      ip: req.ip || '',
      userAgent: getUa(req),
      digitalSignatureMeta: null
    };

    const plainContract = contract.toObject();
    const nextSignatures = [...(plainContract.signatures || []).filter((s) => s.role !== 'admin'), adminSig];
    const finalIntegrity = computeContractIntegrity({
      contractCode: plainContract.contractCode,
      orderId: plainContract.orderId,
      customerId: plainContract.customerId,
      currentVersion: plainContract.currentVersion,
      snapshot: plainContract.snapshot,
      signatures: nextSignatures
    });

    const updated = await Contract.findOneAndUpdate(
      { id: contract.id, status: 'PendingAdmin', currentVersion: contract.currentVersion },
      {
        $set: {
          status: 'Signed',
          signatures: nextSignatures,
          contentHashSha256: finalIntegrity.contentHashSha256,
          integritySeal: finalIntegrity.integritySeal,
          sealedAt: now
        }
      },
      { new: true }
    );

    if (!updated) {
      return res.status(409).json({ message: 'Hợp đồng vừa được xử lý. Vui lòng tải lại.' });
    }

    await appendContractAudit({
      contractId: updated.id,
      contractCode: updated.contractCode,
      action: 'ADMIN_SIGNED',
      actorId: adminUser.id,
      actorEmail: adminUser.email,
      actorRole: adminUser.role,
      ip: req.ip,
      userAgent: getUa(req),
      beforeStatus: 'PendingAdmin',
      afterStatus: 'Signed',
      details: {
        version: updated.currentVersion,
        method: signMethod,
        finalHashSha256: updated.contentHashSha256
      }
    });

    await emitContractNotification({
      recipientId: updated.customerId,
      recipientRole: 'customer',
      title: `Hợp đồng ${updated.contractCode} đã hoàn tất xác nhận 2 bên`,
      message: `Đại diện VELMORA đã xác nhận hợp đồng mua bán trang sức cho đơn ${updated.orderId}. Bạn có thể tải bản PDF và kiểm tra toàn vẹn bất cứ lúc nào.`,
      link: `/contracts?code=${encodeURIComponent(updated.contractCode)}`,
      eventKey: `contract_signed:${updated.id}:v${updated.currentVersion}`
    });

    // Gửi Email biên nhận chứa mã băm SHA-256 làm bằng chứng đối chiếu độc lập ngoài MongoDB
    const contractUrl = `${getFrontendBaseUrl()}/contracts?code=${encodeURIComponent(updated.contractCode)}`;
    sendTrackedEmail({
      recipientEmail: updated.customerEmail,
      recipientUserId: updated.customerId,
      emailType: 'contract_signed_receipt',
      subject: `VELMORA - Hoàn tất Hợp đồng điện tử ${updated.contractCode}`,
      htmlBody: `
        <div style="font-family:Segoe UI,Arial,sans-serif;max-width:600px;margin:0 auto;border:1px solid #e4dacb;border-radius:8px;overflow:hidden;">
          <div style="background:#1c1b19;color:#f5ecd8;padding:18px 24px;text-align:center;">
            <div style="letter-spacing:4px;font-size:18px;font-weight:700;">VELMORA E-CONTRACT</div>
          </div>
          <div style="padding:24px;color:#333;font-size:14px;line-height:1.6;">
            <p>Xin chào <strong>${escapeHtml(updated.customerName)}</strong>,</p>
            <p><strong>Hợp đồng mua bán trang sức điện tử ${escapeHtml(updated.contractCode)}</strong> (Đơn hàng ${escapeHtml(updated.orderId)}) đã được <strong>hai bên hoàn tất xác nhận</strong> và khóa chống chỉnh sửa.</p>
            <div style="background:#faf7f2;border:1px solid #e4dacb;padding:12px 14px;border-radius:6px;margin:14px 0;font-size:12px;">
              <div><strong>Thời điểm niêm phong:</strong> ${now.toLocaleString('vi-VN', { timeZone: 'Asia/Ho_Chi_Minh' })}</div>
              <div><strong>Phiên bản:</strong> v${updated.currentVersion}</div>
              <div><strong>Mã băm toàn vẹn (SHA-256):</strong><br/><code style="word-break:break-all;">${updated.contentHashSha256}</code></div>
            </div>
            <p style="font-size:12px;color:#666;">Vui lòng lưu giữ email này như bằng chứng đối chiếu độc lập về tính toàn vẹn của hợp đồng.</p>
            <div style="text-align:center;margin:18px 0;">
              <a href="${escapeHtml(contractUrl)}" style="display:inline-block;background:#1c1b19;color:#fff;text-decoration:none;padding:11px 22px;border-radius:4px;font-weight:600;">Xem & Tải Hợp Đồng PDF</a>
            </div>
          </div>
        </div>
      `,
      textBody: `Hop dong ${updated.contractCode} da hoan tat xac nhan 2 ben. SHA-256: ${updated.contentHashSha256}. Xem tai: ${contractUrl}`,
      referenceId: updated.id,
      eventKey: `email:contract_signed:${updated.id}:v${updated.currentVersion}`
    }).catch(() => {});

    return res.json({
      message: `Đã hoàn tất ký đại diện VELMORA và niêm phong hợp đồng ${updated.contractCode}.`,
      contract: updated
    });
  } catch (err) {
    console.error('[Admin Sign Error]:', err);
    return res.status(500).json({ message: 'Có lỗi hệ thống khi ký xác nhận hợp đồng.' });
  }
};

// POST /api/contracts/:id/reissue (Admin lập phiên bản mới v2 khi hợp đồng bị Rejected hoặc Expired — CẤM sửa khi Signed)
exports.adminReissueContract = async (req, res) => {
  try {
    const idOrCode = String(req.params.id || '').trim();
    const note = typeof req.body?.note === 'string' ? req.body.note.trim() : '';
    const buyerAddress = typeof req.body?.buyerAddress === 'string' ? req.body.buyerAddress.trim() : '';
    const buyerPhone = typeof req.body?.buyerPhone === 'string' ? req.body.buyerPhone.trim() : '';

    if (buyerPhone && !/^\d{10}$/.test(buyerPhone)) {
      return res.status(400).json({ message: 'Số điện thoại cập nhật phải gồm đúng 10 chữ số.' });
    }

    const contract = await Contract.findOne({ $or: [{ id: idOrCode }, { contractCode: idOrCode }] });
    if (!contract) return res.status(404).json({ message: 'Không tìm thấy hợp đồng.' });

    if (!['Rejected', 'Expired', 'Draft'].includes(contract.status)) {
      return res.status(400).json({
        message: 'Chỉ có thể phát hành lại phiên bản mới cho hợp đồng đang ở trạng thái Từ chối, Hết hạn hoặc Dự thảo.'
      });
    }

    const template = await ensureDefaultTemplate();
    const now = new Date();
    const nextVersion = Number(contract.currentVersion || 1) + 1;
    const prevStatus = contract.status;

    const nextSnapshot = JSON.parse(JSON.stringify(contract.snapshot));
    if (buyerAddress) nextSnapshot.buyer.address = buyerAddress;
    if (buyerPhone) nextSnapshot.buyer.phone = buyerPhone;
    nextSnapshot.templateTitle = template.title;
    nextSnapshot.preamble = template.preamble;
    nextSnapshot.clauses = (template.clauses || []).map((c) => ({ code: c.code, title: c.title, body: c.body }));
    nextSnapshot.warrantyPolicySummary = template.warrantyPolicySummary || '';

    const integrity = computeContractIntegrity({
      contractCode: contract.contractCode,
      orderId: contract.orderId,
      customerId: contract.customerId,
      currentVersion: nextVersion,
      snapshot: nextSnapshot,
      signatures: []
    });

    contract.currentVersion = nextVersion;
    contract.status = 'PendingCustomer';
    contract.templateId = template.id;
    contract.templateCode = template.code;
    contract.templateVersion = template.version;
    contract.expiresAt = new Date(now.getTime() + CONTRACT_EXPIRY_DAYS * 24 * 60 * 60 * 1000);
    contract.snapshot = nextSnapshot;
    contract.signatures = [];
    contract.signingOtp = null;
    contract.rejectedReason = '';
    contract.rejectedAt = null;
    contract.rejectedBy = null;
    contract.contentHashSha256 = integrity.contentHashSha256;
    contract.integritySeal = integrity.integritySeal;
    contract.sealedAt = now;
    contract.versions.push({
      version: nextVersion,
      templateId: template.id,
      templateVersion: template.version,
      snapshot: nextSnapshot,
      contentHashSha256: integrity.contentHashSha256,
      integritySeal: integrity.integritySeal,
      createdAt: now,
      createdBy: req.user.id,
      note: note || `Admin phát hành lại phiên bản v${nextVersion}`
    });
    await contract.save();

    await appendContractAudit({
      contractId: contract.id,
      contractCode: contract.contractCode,
      action: 'ADMIN_REISSUED',
      actorId: req.user.id,
      actorEmail: req.user.email,
      actorRole: req.user.role,
      ip: req.ip,
      userAgent: getUa(req),
      beforeStatus: prevStatus,
      afterStatus: 'PendingCustomer',
      details: { version: nextVersion, note: note || null }
    });

    await emitContractNotification({
      recipientId: contract.customerId,
      recipientRole: 'customer',
      title: `Phiên bản mới v${nextVersion} cho hợp đồng ${contract.contractCode}`,
      message: `Cửa hàng đã cập nhật và gửi lại hợp đồng ${contract.contractCode} (v${nextVersion}). Vui lòng kiểm tra và xác nhận.`,
      link: `/contracts?code=${encodeURIComponent(contract.contractCode)}`,
      eventKey: `contract_reissued:${contract.id}:v${nextVersion}`
    });

    return res.json({
      message: `Đã phát hành lại phiên bản v${nextVersion} cho hợp đồng ${contract.contractCode}.`,
      contract
    });
  } catch (err) {
    return res.status(500).json({ message: 'Không thể phát hành lại phiên bản hợp đồng.' });
  }
};

// POST /api/contracts/:id/cancel (Admin hủy hợp đồng CHƯA Signed — CẤM hủy trực tiếp bản đã Signed)
exports.adminCancelContract = async (req, res) => {
  try {
    const idOrCode = String(req.params.id || '').trim();
    const reason = typeof req.body?.reason === 'string' ? req.body.reason.trim() : '';
    if (reason.length < 5 || reason.length > 500) {
      return res.status(400).json({ message: 'Vui lòng nhập lý do hủy hợp đồng (từ 5 đến 500 ký tự).' });
    }

    const contract = await Contract.findOne({ $or: [{ id: idOrCode }, { contractCode: idOrCode }] });
    if (!contract) return res.status(404).json({ message: 'Không tìm thấy hợp đồng.' });

    if (contract.status === 'Signed') {
      return res.status(400).json({
        message: 'Hợp đồng đã hoàn tất xác nhận (Signed) không thể xóa hay hủy trực tiếp. Vui lòng lập Phụ lục thanh lý/điều chỉnh.'
      });
    }
    if (contract.status === 'Cancelled') {
      return res.status(400).json({ message: 'Hợp đồng này đã ở trạng thái Hủy.' });
    }

    const prevStatus = contract.status;
    contract.status = 'Cancelled';
    contract.cancelledReason = reason;
    contract.cancelledAt = new Date();
    contract.cancelledBy = req.user.id;
    contract.signingOtp = null;
    await contract.save();

    await appendContractAudit({
      contractId: contract.id,
      contractCode: contract.contractCode,
      action: 'CANCELLED',
      actorId: req.user.id,
      actorEmail: req.user.email,
      actorRole: req.user.role,
      ip: req.ip,
      userAgent: getUa(req),
      beforeStatus: prevStatus,
      afterStatus: 'Cancelled',
      details: { reason }
    });

    await emitContractNotification({
      recipientId: contract.customerId,
      recipientRole: 'customer',
      title: `Hợp đồng ${contract.contractCode} đã được hủy`,
      message: `Lý do: ${reason}`,
      link: `/contracts?code=${encodeURIComponent(contract.contractCode)}`,
      eventKey: `contract_admin_cancel:${contract.id}`
    });

    return res.json({ message: `Đã hủy hợp đồng ${contract.contractCode}.`, contract });
  } catch (err) {
    return res.status(500).json({ message: 'Không thể hủy hợp đồng lúc này.' });
  }
};

// POST /api/contracts/:id/addenda (Lập Phụ lục hợp pháp cho hợp đồng ĐÃ Signed — giữ nguyên 100% bản gốc)
exports.adminCreateAddendum = async (req, res) => {
  try {
    const idOrCode = String(req.params.id || '').trim();
    const type = req.body?.type === 'CANCELLATION_LIQUIDATION' ? 'CANCELLATION_LIQUIDATION' : 'AMENDMENT';
    const title = typeof req.body?.title === 'string' ? req.body.title.trim() : '';
    const reason = typeof req.body?.reason === 'string' ? req.body.reason.trim() : '';
    const details = typeof req.body?.details === 'string' ? req.body.details.trim() : '';
    const refundAmount = Math.max(0, Number(req.body?.refundAmount || 0));

    if (title.length < 4 || title.length > 200) {
      return res.status(400).json({ message: 'Tiêu đề phụ lục phải từ 4 đến 200 ký tự.' });
    }
    if (reason.length < 5 || reason.length > 500) {
      return res.status(400).json({ message: 'Lý do lập phụ lục phải từ 5 đến 500 ký tự.' });
    }

    const contract = await Contract.findOne({ $or: [{ id: idOrCode }, { contractCode: idOrCode }] });
    if (!contract) return res.status(404).json({ message: 'Không tìm thấy hợp đồng.' });
    if (contract.status !== 'Signed') {
      return res.status(400).json({ message: 'Chỉ lập Phụ lục cho hợp đồng đã hoàn tất ký 2 bên (Signed).' });
    }

    const now = new Date();
    const nextIdx = (contract.addenda || []).length + 1;
    const addendumCode = `PL-${contract.contractCode}-${String(nextIdx).padStart(2, '0')}`;
    const addendum = {
      addendumCode,
      type,
      title,
      reason,
      details: details.slice(0, 2000),
      refundAmount,
      createdBy: req.user.id,
      createdByEmail: req.user.email,
      createdByRole: req.user.role,
      createdAt: now,
      parentHashSha256: contract.contentHashSha256
    };
    const adHashes = computeAddendumIntegrity(addendum);
    addendum.addendumHashSha256 = adHashes.addendumHashSha256;
    addendum.integritySeal = adHashes.integritySeal;

    contract.addenda.push(addendum);
    await contract.save();

    await appendContractAudit({
      contractId: contract.id,
      contractCode: contract.contractCode,
      action: 'ADDENDUM_ADDED',
      actorId: req.user.id,
      actorEmail: req.user.email,
      actorRole: req.user.role,
      ip: req.ip,
      userAgent: getUa(req),
      beforeStatus: 'Signed',
      afterStatus: 'Signed',
      details: { addendumCode, type, title, reason, refundAmount }
    });

    await emitContractNotification({
      recipientId: contract.customerId,
      recipientRole: 'customer',
      title: `Phụ lục mới ${addendumCode} cho hợp đồng ${contract.contractCode}`,
      message: `${title} — Lý do: ${reason}`,
      link: `/contracts?code=${encodeURIComponent(contract.contractCode)}`,
      eventKey: `contract_addendum:${contract.id}:${addendumCode}`
    });

    return res.status(201).json({
      message: `Đã lập và niêm phong phụ lục ${addendumCode} thành công (bản gốc hợp đồng giữ nguyên).`,
      addendum,
      contract
    });
  } catch (err) {
    return res.status(500).json({ message: 'Không thể lập phụ lục hợp đồng.' });
  }
};

// GET /api/contracts/:id/verify (Kiểm tra toàn vẹn 3 lớp: SHA-256 + HMAC ngoài DB + Chuỗi Audit Log)
exports.verifyContract = async (req, res) => {
  try {
    const idOrCode = String(req.params.id || '').trim();
    const contract = await Contract.findOne({ $or: [{ id: idOrCode }, { contractCode: idOrCode }] }).lean();
    const ok = await assertContractAccess(contract, req, res);
    if (!ok) return;

    const auditLogs = await ContractAuditLog.find({ contractId: contract.id }).sort({ sequence: 1 }).lean();
    const report = verifyContractFullIntegrity(contract, auditLogs);

    if (report.tampered) {
      recordSecurityEvent({
        eventType: 'CONTRACT_INTEGRITY_MISMATCH',
        severity: 'critical',
        actorId: req.user.id,
        actorEmail: req.user.email,
        actorRole: req.user.role,
        ip: req.ip,
        method: 'GET',
        path: req.originalUrl,
        statusCode: 200,
        message: `CẢNH BÁO NGHIÊM TRỌNG: Phát hiện sai lệch toàn vẹn trên hợp đồng ${contract.contractCode}`,
        metadata: report.checks
      });
    }

    return res.json({
      contractCode: contract.contractCode,
      status: contract.status,
      ...report
    });
  } catch (err) {
    return res.status(500).json({ message: 'Không thể kiểm tra tính toàn vẹn hợp đồng.' });
  }
};

// GET /api/contracts/:id/pdf (Sinh PDF tiếng Việt động trên RAM, không lưu thư mục public)
exports.downloadContractPdf = async (req, res) => {
  try {
    const idOrCode = String(req.params.id || '').trim();
    const contract = await Contract.findOne({ $or: [{ id: idOrCode }, { contractCode: idOrCode }] }).lean();
    const ok = await assertContractAccess(contract, req, res);
    if (!ok) return;

    const pdfBuffer = await generateContractPdfBuffer(contract);
    await appendContractAudit({
      contractId: contract.id,
      contractCode: contract.contractCode,
      action: 'PDF_DOWNLOADED',
      actorId: req.user.id,
      actorEmail: req.user.email,
      actorRole: req.user.role,
      ip: req.ip,
      userAgent: getUa(req)
    }).catch(() => {});

    const safeCode = String(contract.contractCode || 'contract').replace(/[^A-Za-z0-9_-]/g, '');
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `attachment; filename="VELMORA-${safeCode}.pdf"`);
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, private');
    res.setHeader('Pragma', 'no-cache');
    return res.send(pdfBuffer);
  } catch (err) {
    console.error('[Contract PDF Error]:', err);
    return res.status(500).json({ message: 'Không thể xuất tệp PDF hợp đồng lúc này.' });
  }
};

// GET /api/contracts/:id/audit-logs (Admin hoặc chủ hợp đồng xem nhật ký kiểm toán Hash-Chain)
exports.getContractAuditLogs = async (req, res) => {
  try {
    const idOrCode = String(req.params.id || '').trim();
    const contract = await Contract.findOne({ $or: [{ id: idOrCode }, { contractCode: idOrCode }] }).lean();
    const ok = await assertContractAccess(contract, req, res);
    if (!ok) return;

    const logs = await ContractAuditLog.find({ contractId: contract.id }).sort({ sequence: -1 }).lean();
    const integrity = verifyContractFullIntegrity(contract, logs);
    return res.json({
      contractCode: contract.contractCode,
      auditChainValid: integrity.checks.auditChainValid,
      brokenAuditSequence: integrity.brokenAuditSequence,
      logs
    });
  } catch (err) {
    return res.status(500).json({ message: 'Không thể tải nhật ký kiểm toán hợp đồng.' });
  }
};

// ===== QUẢN LÝ MẪU HỢP ĐỒNG CÓ PHIÊN BẢN BẤT BIẾN (ADMIN) =====

// GET /api/contracts/templates
exports.getTemplates = async (req, res) => {
  try {
    await ensureDefaultTemplate();
    const templates = await ContractTemplate.find().sort({ version: -1, createdAt: -1 }).lean();
    return res.json(templates);
  } catch (err) {
    return res.status(500).json({ message: 'Không thể tải danh sách mẫu hợp đồng.' });
  }
};

// POST /api/contracts/templates (Luôn tạo phiên bản mới version + 1, KHÔNG ghi đè mẫu cũ hay hợp đồng cũ)
exports.createTemplateVersion = async (req, res) => {
  try {
    const body = req.body || {};
    const code = typeof body.code === 'string' && body.code.trim()
      ? body.code.trim().toUpperCase().replace(/[^A-Z0-9_-]/g, '').slice(0, 40)
      : 'VELMORA_SALES_DEFAULT';
    const title = typeof body.title === 'string' ? body.title.trim() : '';
    const preamble = typeof body.preamble === 'string' ? body.preamble.trim() : '';
    const warrantyPolicySummary = typeof body.warrantyPolicySummary === 'string' ? body.warrantyPolicySummary.trim() : '';
    const rawClauses = Array.isArray(body.clauses) ? body.clauses : [];

    if (title.length < 4 || title.length > 200) {
      return res.status(400).json({ message: 'Tiêu đề mẫu hợp đồng phải từ 4 đến 200 ký tự.' });
    }
    const cleanClauses = rawClauses
      .filter((c) => c && typeof c.title === 'string' && typeof c.body === 'string' && c.title.trim() && c.body.trim())
      .slice(0, 20)
      .map((c, idx) => ({
        code: typeof c.code === 'string' && c.code.trim() ? c.code.trim().slice(0, 30) : `DIEU_${idx + 1}`,
        title: c.title.trim().slice(0, 200),
        body: c.body.trim().slice(0, 3000)
      }));
    if (cleanClauses.length === 0) {
      return res.status(400).json({ message: 'Mẫu hợp đồng phải có ít nhất 1 điều khoản hợp lệ.' });
    }

    const latest = await ContractTemplate.findOne({ code }).sort({ version: -1 }).lean();
    const nextVersion = latest ? Number(latest.version) + 1 : 1;

    const sellerRaw = body.sellerInfo && typeof body.sellerInfo === 'object' ? body.sellerInfo : {};
    const sellerInfo = {
      companyName: String(sellerRaw.companyName || latest?.sellerInfo?.companyName || 'CÔNG TY TNHH TRANG SỨC CAO CẤP VELMORA').trim().slice(0, 200),
      address: String(sellerRaw.address || latest?.sellerInfo?.address || '123 Đường Đồng Khởi, Quận 1, TP. Hồ Chí Minh').trim().slice(0, 300),
      phone: String(sellerRaw.phone || latest?.sellerInfo?.phone || '1900 520 131').trim().slice(0, 30),
      email: String(sellerRaw.email || latest?.sellerInfo?.email || 'contact@velmora.com').trim().slice(0, 120),
      representative: String(sellerRaw.representative || latest?.sellerInfo?.representative || 'Đại diện Quản trị VELMORA Jewelry House').trim().slice(0, 150),
      taxCode: String(sellerRaw.taxCode || latest?.sellerInfo?.taxCode || '').trim().slice(0, 80)
    };

    // Ngừng kích hoạt phiên bản cũ trước khi bật phiên bản mới (bản cũ vẫn giữ nguyên trong DB để đối chiếu)
    await ContractTemplate.updateMany({ isActive: true }, { $set: { isActive: false } });

    const created = await ContractTemplate.create({
      id: crypto.randomUUID(),
      code,
      version: nextVersion,
      title,
      sellerInfo,
      preamble: preamble.slice(0, 2000),
      clauses: cleanClauses,
      warrantyPolicySummary: warrantyPolicySummary.slice(0, 1000),
      isActive: true,
      createdBy: req.user.id,
      createdByEmail: req.user.email
    });

    return res.status(201).json({
      message: `Đã lưu mẫu hợp đồng phiên bản v${nextVersion} (các hợp đồng đã lập trước đây hoàn toàn không bị thay đổi).`,
      template: created
    });
  } catch (err) {
    return res.status(500).json({ message: 'Không thể lưu phiên bản mẫu hợp đồng mới.' });
  }
};

// PATCH /api/contracts/templates/:id/toggle
exports.toggleTemplateActive = async (req, res) => {
  try {
    const tpl = await ContractTemplate.findOne({ id: req.params.id });
    if (!tpl) return res.status(404).json({ message: 'Không tìm thấy mẫu hợp đồng.' });
    if (!tpl.isActive) {
      await ContractTemplate.updateMany({ isActive: true }, { $set: { isActive: false } });
      tpl.isActive = true;
    } else {
      const otherCount = await ContractTemplate.countDocuments({ id: { $ne: tpl.id }, isActive: true });
      if (otherCount === 0) {
        return res.status(400).json({ message: 'Cần có ít nhất 1 phiên bản mẫu hợp đồng đang kích hoạt.' });
      }
      tpl.isActive = false;
    }
    await tpl.save();
    return res.json({ message: 'Cập nhật trạng thái mẫu hợp đồng thành công.', template: tpl });
  } catch (err) {
    return res.status(500).json({ message: 'Không thể cập nhật trạng thái mẫu hợp đồng.' });
  }
};
