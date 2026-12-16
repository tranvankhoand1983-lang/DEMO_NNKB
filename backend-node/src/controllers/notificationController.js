const Notification = require('../models/Notification');
const EmailLog = require('../models/EmailLog');
const { retryFailedEmails, isSmtpConfigured } = require('../utils/emailService');

const resolveRecipientId = (req) => {
  const role = String(req.user.role || '').toLowerCase();
  if ((role === 'admin' || role === 'staff') && req.query.scope === 'store') {
    return 'store';
  }
  return req.user.id;
};

// GET /api/notifications?scope=store&limit=30
exports.getNotifications = async (req, res) => {
  try {
    const recipientId = resolveRecipientId(req);
    const limit = Math.min(100, Math.max(5, Number(req.query.limit) || 30));

    const [notifications, unreadCount] = await Promise.all([
      Notification.find({ recipientId }).sort({ createdAt: -1 }).limit(limit).lean(),
      Notification.countDocuments({ recipientId, isRead: false })
    ]);

    res.json({ notifications, unreadCount });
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
