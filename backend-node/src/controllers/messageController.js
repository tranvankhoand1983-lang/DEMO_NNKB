const crypto = require('crypto');
const Conversation = require('../models/Conversation');
const Message = require('../models/Message');
const Notification = require('../models/Notification');
const Product = require('../models/Product');
const User = require('../models/User');
const { ensureCustomerConversation } = require('../utils/orderEventService');
const { emitToUser, emitToStore } = require('../utils/socketServer');
const { sendStoreChatReplyEmail } = require('../utils/emailService');

const buildProductSnapshotFromDb = async (productId, variantSize = '') => {
  const pid = Number(productId);
  if (!Number.isFinite(pid) || pid <= 0) return null;
  const prod = await Product.findOne({ id: pid }).lean();
  if (!prod) return null;
  const variant = variantSize
    ? (prod.variants || []).find((v) => String(v.size) === String(variantSize))
    : null;
  return {
    id: prod.id,
    sku: variant?.sku || prod.sku || '',
    name: prod.name,
    price: Number(variant?.price || prod.price || 0),
    originalPrice: variant?.originalPrice || prod.originalPrice || null,
    image: (Array.isArray(prod.images) && prod.images[0]) || '',
    category: prod.categoryName || prod.category || '',
    variantSize: variantSize || '',
    url: `/products/${prod.id}`
  };
};

// GET /api/messages/my-conversation?page=1&limit=30 (Customer)
exports.getMyConversation = async (req, res) => {
  try {
    const requestedConvId = typeof req.query.conversationId === 'string' ? req.query.conversationId.trim() : '';
    const ensured = await ensureCustomerConversation(req.user.id);
    if (!ensured || !ensured.conv) {
      return res.status(404).json({ message: 'Không thể khởi tạo cuộc trò chuyện.' });
    }
    const { conv } = ensured;

    // Bảo vệ quyền truy cập: không cho phép khách xem cuộc trò chuyện của khách khác bằng cách đoán ID
    if (requestedConvId && requestedConvId !== conv.id) {
      return res.status(403).json({
        message: 'Bạn không có quyền truy cập cuộc trò chuyện này.',
        ownConversationId: conv.id
      });
    }

    const page = Math.max(1, Number(req.query.page) || 1);
    const limit = Math.min(100, Math.max(10, Number(req.query.limit) || 30));
    const total = await Message.countDocuments({ conversationId: conv.id });

    // Lấy theo thứ tự mới nhất giảm dần để phân trang, rồi đảo lại tăng dần theo thời gian hiển thị
    const latestBatch = await Message.find({ conversationId: conv.id })
      .sort({ createdAt: -1 })
      .skip((page - 1) * limit)
      .limit(limit)
      .lean();
    const messages = latestBatch.reverse();

    res.json({
      conversation: conv,
      messages,
      pagination: {
        page,
        limit,
        total,
        hasMore: page * limit < total
      }
    });
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
};

// POST /api/messages/send (Customer sends text or product message to store)
exports.sendCustomerMessage = async (req, res) => {
  try {
    const content = typeof req.body.content === 'string' ? req.body.content.trim() : '';
    const requestedType = req.body.type === 'product' || req.body.productId ? 'product' : 'text';
    const productId = req.body.productId ? Number(req.body.productId) : null;
    const variantSize = typeof req.body.variantSize === 'string' ? req.body.variantSize.trim() : '';

    if (requestedType === 'text' && !content) {
      return res.status(400).json({ message: 'Vui lòng nhập nội dung tin nhắn.' });
    }
    if (content.length > 4000) {
      return res.status(400).json({ message: 'Tin nhắn không được vượt quá 4000 ký tự.' });
    }

    let productSnapshot = null;
    if (requestedType === 'product') {
      productSnapshot = await buildProductSnapshotFromDb(productId, variantSize);
      if (!productSnapshot) {
        return res.status(404).json({ message: 'Sản phẩm đính kèm không tồn tại.' });
      }
    }

    const ensured = await ensureCustomerConversation(req.user.id);
    const { conv } = ensured;
    const senderName = req.user.fullName || req.user.name || 'Khách hàng';
    const finalContent =
      content || (productSnapshot ? `Tôi muốn hỏi thêm về sản phẩm: ${productSnapshot.name}` : '');

    const msg = await Message.create({
      id: crypto.randomUUID(),
      conversationId: conv.id,
      senderId: req.user.id,
      senderName,
      senderRole: 'customer',
      recipientId: 'store',
      type: requestedType,
      content: finalContent,
      productId: productSnapshot ? productSnapshot.id : null,
      productSnapshot,
      isRead: false,
      createdAt: new Date()
    });

    conv.lastMessageText =
      requestedType === 'product'
        ? `[Sản phẩm] ${productSnapshot.name}${content ? `: ${content}` : ''}`.slice(0, 200)
        : finalContent.slice(0, 200);
    conv.lastMessageType = requestedType;
    conv.lastMessageSenderRole = 'customer';
    conv.lastMessageAt = msg.createdAt;
    conv.unreadByStore = (conv.unreadByStore || 0) + 1;
    await conv.save();

    // Tạo thông báo cho cửa hàng (lưu DB)
    const storeNotif = await Notification.create({
      id: crypto.randomUUID(),
      recipientId: 'store',
      recipientRole: 'admin',
      type: 'chat_message',
      title: `Tin nhắn mới từ ${senderName}`,
      message: conv.lastMessageText,
      link: `/admin/messages?conversation=${conv.id}`,
      conversationId: conv.id,
      isRead: false,
      createdAt: new Date()
    });

    emitToUser(req.user.id, 'chat:new_message', { message: msg, conversation: conv });
    emitToStore('chat:new_message', { message: msg, conversation: conv });
    emitToStore('notification:new', { notification: storeNotif });

    res.status(201).json({ message: msg, conversation: conv });
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
};

// GET /api/messages/admin/conversations (Admin / Staff)
exports.listAdminConversations = async (req, res) => {
  try {
    const search = typeof req.query.search === 'string' ? req.query.search.trim() : '';
    const filter = {};
    if (search) {
      const rx = { $regex: search.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), $options: 'i' };
      filter.$or = [{ customerName: rx }, { customerEmail: rx }, { lastMessageText: rx }];
    }

    const conversations = await Conversation.find(filter).sort({ lastMessageAt: -1 }).lean();
    const totalUnreadByStore = conversations.reduce((sum, c) => sum + (c.unreadByStore || 0), 0);

    res.json({ conversations, totalUnreadByStore });
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
};

// GET /api/messages/admin/conversations/:conversationId?page=1&limit=30 (Admin / Staff)
exports.getAdminConversationDetail = async (req, res) => {
  try {
    const conv = await Conversation.findOne({ id: req.params.conversationId }).lean();
    if (!conv) return res.status(404).json({ message: 'Không tìm thấy cuộc trò chuyện.' });

    const customer = await User.findOne({ id: conv.customerId })
      .select('id fullName name email phone avatar address defaultAddress createdAt walletBalance')
      .lean();

    const page = Math.max(1, Number(req.query.page) || 1);
    const limit = Math.min(100, Math.max(10, Number(req.query.limit) || 30));
    const total = await Message.countDocuments({ conversationId: conv.id });

    const latestBatch = await Message.find({ conversationId: conv.id })
      .sort({ createdAt: -1 })
      .skip((page - 1) * limit)
      .limit(limit)
      .lean();

    res.json({
      conversation: conv,
      customer,
      messages: latestBatch.reverse(),
      pagination: {
        page,
        limit,
        total,
        hasMore: page * limit < total
      }
    });
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
};

// POST /api/messages/admin/conversations/:conversationId/reply (Admin / Staff replies to customer + Email!)
exports.replyToCustomer = async (req, res) => {
  try {
    const conv = await Conversation.findOne({ id: req.params.conversationId });
    if (!conv) return res.status(404).json({ message: 'Không tìm thấy cuộc trò chuyện.' });

    const content = typeof req.body.content === 'string' ? req.body.content.trim() : '';
    const requestedType = req.body.type === 'product' || req.body.productId ? 'product' : 'text';
    const productId = req.body.productId ? Number(req.body.productId) : null;
    const variantSize = typeof req.body.variantSize === 'string' ? req.body.variantSize.trim() : '';

    if (requestedType === 'text' && !content) {
      return res.status(400).json({ message: 'Vui lòng nhập nội dung phản hồi.' });
    }
    if (content.length > 4000) {
      return res.status(400).json({ message: 'Tin nhắn không được vượt quá 4000 ký tự.' });
    }

    let productSnapshot = null;
    if (requestedType === 'product') {
      productSnapshot = await buildProductSnapshotFromDb(productId, variantSize);
      if (!productSnapshot) {
        return res.status(404).json({ message: 'Sản phẩm đính kèm không tồn tại.' });
      }
    }

    const senderRole = String(req.user.role || 'admin').toLowerCase() === 'staff' ? 'staff' : 'admin';
    const senderName = `VELMORA (${req.user.fullName || req.user.name || 'Cửa hàng'})`;
    const finalContent = content || (productSnapshot ? `Gợi ý sản phẩm: ${productSnapshot.name}` : '');

    // 1. Lưu tin nhắn vào Database
    const msg = await Message.create({
      id: crypto.randomUUID(),
      conversationId: conv.id,
      senderId: req.user.id,
      senderName,
      senderRole,
      recipientId: conv.customerId,
      type: requestedType,
      content: finalContent,
      productId: productSnapshot ? productSnapshot.id : null,
      productSnapshot,
      isRead: false,
      createdAt: new Date()
    });

    conv.lastMessageText = finalContent.slice(0, 200);
    conv.lastMessageType = requestedType;
    conv.lastMessageSenderRole = senderRole;
    conv.lastMessageAt = msg.createdAt;
    conv.unreadByCustomer = (conv.unreadByCustomer || 0) + 1;
    await conv.save();

    // 2. Tạo thông báo trong hệ thống cho khách hàng
    const customerNotif = await Notification.create({
      id: crypto.randomUUID(),
      recipientId: conv.customerId,
      recipientRole: 'customer',
      type: 'chat_message',
      title: 'Cửa hàng VELMORA đã nhắn tin cho bạn',
      message: finalContent.slice(0, 180),
      link: `/messages?conversation=${conv.id}`,
      conversationId: conv.id,
      isRead: false,
      createdAt: new Date()
    });

    // 3. Đẩy realtime qua Socket.IO
    emitToUser(conv.customerId, 'chat:new_message', { message: msg, conversation: conv });
    emitToUser(conv.customerId, 'notification:new', { notification: customerNotif });
    emitToStore('chat:new_message', { message: msg, conversation: conv });

    // 4. Gửi Email thông báo thực tế đến email đã đăng ký của khách hàng (có chống trùng & ghi EmailLog)
    const customer = await User.findOne({ id: conv.customerId }).select('id fullName name email').lean();
    const emailResult = await sendStoreChatReplyEmail({
      customer,
      conversationId: conv.id,
      messageId: msg.id,
      previewText: finalContent
    }).catch((err) => ({ sent: false, error: err.message }));

    res.status(201).json({
      message: msg,
      conversation: conv,
      notification: customerNotif,
      email: {
        sent: Boolean(emailResult?.sent),
        configured: emailResult?.configured ?? false,
        status: emailResult?.log?.status || 'unknown',
        error: emailResult?.error || null
      }
    });
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
};

// PATCH /api/messages/conversations/:conversationId/read (Customer or Admin)
exports.markConversationRead = async (req, res) => {
  try {
    const conv = await Conversation.findOne({ id: req.params.conversationId });
    if (!conv) return res.status(404).json({ message: 'Không tìm thấy cuộc trò chuyện.' });

    const role = String(req.user.role || '').toLowerCase();
    const isStore = role === 'admin' || role === 'staff';
    const isStoreView = isStore && req.query.as !== 'customer';

    if (!isStore && conv.customerId !== req.user.id) {
      return res.status(403).json({ message: 'Bạn không có quyền thao tác trên cuộc trò chuyện này.' });
    }

    const now = new Date();
    if (isStoreView) {
      await Message.updateMany(
        { conversationId: conv.id, senderRole: 'customer', isRead: false },
        { $set: { isRead: true, readAt: now } }
      );
      conv.unreadByStore = 0;
      await Notification.updateMany(
        { recipientId: 'store', conversationId: conv.id, isRead: false },
        { $set: { isRead: true, readAt: now } }
      );
    } else {
      await Message.updateMany(
        { conversationId: conv.id, senderRole: { $in: ['admin', 'staff', 'system'] }, isRead: false },
        { $set: { isRead: true, readAt: now } }
      );
      conv.unreadByCustomer = 0;
      await Notification.updateMany(
        { recipientId: req.user.id, conversationId: conv.id, isRead: false },
        { $set: { isRead: true, readAt: now } }
      );
    }
    await conv.save();

    emitToUser(conv.customerId, 'chat:messages_read', { conversationId: conv.id, reader: isStoreView ? 'store' : 'customer', readAt: now });
    emitToStore('chat:messages_read', { conversationId: conv.id, reader: isStoreView ? 'store' : 'customer', readAt: now });

    res.json({ success: true, conversation: conv });
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
};

// GET /api/messages/unread-summary (Customer or Admin ?scope=store)
exports.getUnreadSummary = async (req, res) => {
  try {
    const role = String(req.user.role || '').toLowerCase();
    const isStoreScope = (role === 'admin' || role === 'staff') && req.query.scope === 'store';

    if (isStoreScope) {
      const [convs, unreadNotifications] = await Promise.all([
        Conversation.find({}, { unreadByStore: 1 }).lean(),
        Notification.countDocuments({ recipientId: 'store', isRead: false })
      ]);
      const unreadMessages = convs.reduce((s, c) => s + (c.unreadByStore || 0), 0);
      return res.json({ unreadMessages, unreadNotifications });
    }

    const [conv, unreadNotifications] = await Promise.all([
      Conversation.findOne({ customerId: req.user.id }, { unreadByCustomer: 1 }).lean(),
      Notification.countDocuments({ recipientId: req.user.id, isRead: false })
    ]);
    return res.json({
      unreadMessages: conv?.unreadByCustomer || 0,
      unreadNotifications
    });
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
};
