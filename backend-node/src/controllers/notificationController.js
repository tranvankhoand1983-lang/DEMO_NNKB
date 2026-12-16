const Notification = require('../models/Notification');
const EmailLog = require('../models/EmailLog');
const Promotion = require('../models/Promotion');
const UserVoucher = require('../models/UserVoucher');
const { retryFailedEmails, isSmtpConfigured } = require('../utils/emailService');
const { checkExpiringSavedVouchers } = require('../utils/marketingNotificationService');

const resolveRecipientId = (req) => {
  const role = String(req.user.role || '').toLowerCase();
  if ((role === 'admin' || role === 'staff') && req.query.scope === 'store') {
    return 'store';
  }
  return req.user.id;
};

// GET /api/notifications?scope=store&limit=30
// Đồng bộ dữ liệu nguồn thống nhất (Single Source of Truth) giữa Thông báo và Ưu đãi của tôi
exports.getNotifications = async (req, res) => {
  try {
    const recipientId = resolveRecipientId(req);
    const limit = Math.min(100, Math.max(5, Number(req.query.limit) || 30));

    const [notifications, unreadCount] = await Promise.all([
      Notification.find({ recipientId }).sort({ createdAt: -1 }).limit(limit).lean(),
      Notification.countDocuments({ recipientId, isRead: false })
    ]);

    let enriched = notifications;
    if (recipientId !== 'store') {
      const promoIds = [
        ...new Set(notifications.map((n) => Number(n.promotionId)).filter((x) => Number.isFinite(x) && x > 0))
      ];
      if (promoIds.length > 0) {
        const now = new Date();
        const [promos, userVouchers] = await Promise.all([
          Promotion.find({ id: { $in: promoIds } }).lean(),
          UserVoucher.find({ userId: recipientId, promotionId: { $in: promoIds } }).lean()
        ]);
        const promoMap = new Map(promos.map((p) => [Number(p.id), p]));
        const uvMap = new Map(userVouchers.map((uv) => [Number(uv.promotionId), uv]));

        enriched = notifications.map((n) => {
          const pid = Number(n.promotionId);
          if (!pid) return n;
          const promo = promoMap.get(pid);
          const uv = uvMap.get(pid);
          if (!promo) {
            return {
              ...n,
              promotionMeta: {
                id: pid,
                isDeleted: true,
                isActive: false,
                isExpired: true,
                isSaved: false,
                isUsed: false,
                canSave: false
              }
            };
          }
          const isExpired = Boolean(promo.endDate && now > new Date(promo.endDate));
          const isOutOfStock = Boolean(promo.usageLimit && (promo.usedCount || 0) >= promo.usageLimit);
          const isActive = Boolean(promo.isActive && promo.isVisible !== false);
          return {
            ...n,
            promotionMeta: {
              id: promo.id,
              code: promo.code,
              name: promo.name,
              discount: promo.discount,
              endDate: promo.endDate,
              minOrderAmount: promo.minOrderAmount || 0,
              isDeleted: false,
              isActive,
              isExpired,
              isOutOfStock,
              isSaved: Boolean(uv),
              isUsed: Boolean(uv?.isUsed),
              canSave: isActive && !isExpired && !isOutOfStock && !uv
            }
          };
        });
      }
    }

    res.json({ notifications: enriched, unreadCount });
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
};

// PATCH /api/notifications/:id/read
exports.markAsRead = async (req, res) => {
  try {
    const role = String(req.user.role || '').toLowerCase();
    const isStore = role === 'admin' || role === 'staff';
    const notif = await Notification.findOne({ id: req.params.id });
    if (!notif) return res.status(404).json({ message: 'Không tìm thấy thông báo.' });

    const allowed =
      notif.recipientId === req.user.id || (isStore && notif.recipientId === 'store');
    if (!allowed) {
      return res.status(403).json({ message: 'Bạn không có quyền truy cập thông báo này.' });
    }

    if (!notif.isRead) {
      notif.isRead = true;
      notif.readAt = new Date();
      await notif.save();
    }
    res.json({ success: true, notification: notif });
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
};

// PATCH /api/notifications/read-all?scope=store
exports.markAllAsRead = async (req, res) => {
  try {
    const recipientId = resolveRecipientId(req);
    await Notification.updateMany(
      { recipientId, isRead: false },
      { $set: { isRead: true, readAt: new Date() } }
    );
    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
};

// POST /api/notifications/check-expiring-vouchers (Admin trigger kiểm tra nhắc mã sắp hết hạn 24h)
exports.triggerExpiringVoucherCheck = async (req, res) => {
  try {
    const result = await checkExpiringSavedVouchers();
    res.json({ success: true, ...result });
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
};

// GET /api/notifications/email-logs (Admin)
exports.getEmailLogs = async (req, res) => {
  try {
    const logs = await EmailLog.find().sort({ createdAt: -1 }).limit(100).lean();
    res.json({ smtpConfigured: isSmtpConfigured(), logs });
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
};

// POST /api/notifications/email-logs/retry (Admin)
exports.triggerEmailRetry = async (req, res) => {
  try {
    const result = await retryFailedEmails();
    res.json({ smtpConfigured: isSmtpConfigured(), ...result });
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
};
