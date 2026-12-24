const crypto = require('crypto');
const ContactMessage = require('../models/ContactMessage');
const Notification = require('../models/Notification');
const { emitToStore } = require('../utils/socketServer');

const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

// POST /api/contactmessages — Lưu lời nhắn liên hệ thật vào MongoDB & thông báo cho Admin
exports.createContactMessage = async (req, res) => {
  try {
    const body = req.body || {};
    const fullName = typeof body.fullName === 'string' ? body.fullName.trim() : '';
    const email = typeof body.email === 'string' ? body.email.trim().toLowerCase() : '';
    const phone = typeof body.phone === 'string' ? body.phone.trim() : '';
    const subject = typeof body.subject === 'string' ? body.subject.trim() : '';
    const message = typeof body.message === 'string' ? body.message.trim() : '';

    if (fullName.length < 2 || fullName.length > 120) {
      return res.status(400).json({ message: 'Vui lòng nhập họ và tên hợp lệ (từ 2 đến 120 ký tự).' });
    }
    if (!EMAIL_REGEX.test(email) || email.length > 180) {
      return res.status(400).json({ message: 'Địa chỉ email không đúng định dạng.' });
    }
    if (phone && (phone.length > 30 || !/^[0-9+\-\s().]{8,30}$/.test(phone))) {
      return res.status(400).json({ message: 'Số điện thoại không đúng định dạng.' });
    }
    if (subject.length < 2 || subject.length > 200) {
      return res.status(400).json({ message: 'Vui lòng nhập chủ đề (từ 2 đến 200 ký tự).' });
    }
    if (message.length < 5 || message.length > 3000) {
      return res.status(400).json({ message: 'Nội dung lời nhắn cần từ 5 đến 3000 ký tự.' });
    }

    const doc = await ContactMessage.create({
      id: crypto.randomUUID(),
      userId: req.user?.id || null,
      fullName,
      email,
      phone,
      subject,
      message,
      status: 'new',
      createdAt: new Date()
    });

    // Tạo thông báo thời gian thực cho Admin
    try {
      const notif = await Notification.create({
        id: crypto.randomUUID(),
        recipientId: 'store',
        recipientRole: 'admin',
        type: 'contact_message',
        title: `Liên hệ mới từ ${fullName}`,
        message: `[${subject}] ${message.slice(0, 140)}`,
        link: '/admin/content?tab=contacts',
        eventKey: `contact:${doc.id}`,
        isRead: false,
        createdAt: new Date()
      });
      emitToStore('notification:new', { notification: notif });
    } catch {}

    return res.status(201).json({
      message: 'Cảm ơn bạn đã liên hệ! Lời nhắn của bạn đã được ghi nhận và đội ngũ VELMORA sẽ phản hồi sớm nhất.',
      data: {
        id: doc.id,
        fullName: doc.fullName,
        email: doc.email,
        subject: doc.subject,
        status: doc.status,
        createdAt: doc.createdAt
      }
    });
  } catch (err) {
    return res.status(500).json({ message: 'Không thể gửi lời nhắn lúc này. Vui lòng thử lại sau.' });
  }
};

// GET /api/contactmessages (Admin / Staff)
exports.getContactMessages = async (req, res) => {
  try {
    const list = await ContactMessage.find().sort({ createdAt: -1 }).limit(100).lean();
    return res.json(list);
  } catch (err) {
    return res.status(500).json({ message: err.message });
  }
};

// PATCH /api/contactmessages/:id/status (Admin / Staff)
exports.updateContactStatus = async (req, res) => {
  try {
    const status = String(req.body?.status || '').trim().toLowerCase();
    if (!['new', 'read', 'replied'].includes(status)) {
      return res.status(400).json({ message: 'Trạng thái không hợp lệ.' });
    }
    const updated = await ContactMessage.findOneAndUpdate(
      { id: req.params.id },
      { $set: { status } },
      { new: true }
    ).lean();
    if (!updated) return res.status(404).json({ message: 'Không tìm thấy lời nhắn liên hệ.' });
    return res.json(updated);
  } catch (err) {
    return res.status(500).json({ message: err.message });
  }
};
