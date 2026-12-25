const crypto = require('crypto');
const User = require('../models/User');
const Product = require('../models/Product');
const Conversation = require('../models/Conversation');
const Message = require('../models/Message');
const Notification = require('../models/Notification');
const { emitToUser, emitToStore } = require('./socketServer');
const { sendOrderEventEmail } = require('./emailService');
const {
  autoCreateContractForPaidOrder,
  syncContractOnOrderCancelled
} = require('./contractService');

const formatVnd = (n) => `${new Intl.NumberFormat('vi-VN').format(Math.round(Number(n) || 0))}₫`;

// Đảm bảo mỗi khách hàng luôn có đúng 1 cuộc trò chuyện với cửa hàng
const ensureCustomerConversation = async (customerId) => {
  if (!customerId || customerId === 'guest') return null;
  let conv = await Conversation.findOne({ customerId });
  const user = await User.findOne({ id: customerId }).select('id fullName name email avatar');
  if (!conv) {
    try {
      conv = await Conversation.create({
        id: crypto.randomUUID(),
        customerId,
        customerName: user?.fullName || user?.name || 'Khách hàng',
        customerEmail: user?.email || '',
        customerAvatar: user?.avatar || null,
        lastMessageText: '',
        lastMessageType: 'text',
        lastMessageAt: new Date(),
        unreadByCustomer: 0,
        unreadByStore: 0
      });
    } catch (err) {
      if (err && err.code === 11000) {
        conv = await Conversation.findOne({ customerId });
      } else {
        throw err;
      }
    }
  } else if (user) {
    const nextName = user.fullName || user.name || conv.customerName;
    if (conv.customerName !== nextName || conv.customerEmail !== (user.email || '') || conv.customerAvatar !== (user.avatar || null)) {
      conv.customerName = nextName;
      conv.customerEmail = user.email || '';
      conv.customerAvatar = user.avatar || null;
      await conv.save();
    }
  }
  return { conv, user };
};

// Xây dựng snapshot đơn hàng đầy đủ từ dữ liệu thực trong DB
const buildOrderSnapshot = async (order, extra = {}) => {
  const prodIds = [...new Set((order.items || []).map((i) => Number(i.productId)).filter(Boolean))];
  const products = prodIds.length ? await Product.find({ id: { $in: prodIds } }).lean() : [];
  const prodMap = new Map(products.map((p) => [Number(p.id), p]));

  const items = (order.items || []).map((it) => {
    const p = prodMap.get(Number(it.productId));
    const unitPrice = Number(it.priceAtPurchase ?? it.product?.price ?? p?.price ?? 0);
    const qty = Number(it.quantity || 1);
    const img =
      (Array.isArray(it.product?.images) && it.product.images[0]) ||
      (Array.isArray(p?.images) && p.images[0]) ||
      '';
    return {
      productId: Number(it.productId || p?.id || 0),
      name: it.product?.name || p?.name || 'Sản phẩm VELMORA',
      image: img,
      size: it.size || '',
      quantity: qty,
      unitPrice,
      lineTotal: unitPrice * qty
    };
  });

  const subtotal = items.reduce((s, it) => s + it.lineTotal, 0);
  const shippingFee = Number(order.shippingFee || 0);
  const discountAmount = Number(order.discountAmount || 0);
  const totalAmount = Number(order.totalAmount ?? order.total ?? Math.max(0, subtotal + shippingFee - discountAmount));

  const fullAddress = [order.apartment, order.address, order.city, order.country]
    .filter((x) => x && String(x).trim())
    .join(', ');

  return {
    orderId: order.id,
    transactionId: extra.transactionId || order.paymentTransactionId || (order.paymentOrderCode ? String(order.paymentOrderCode) : null),
    orderDate: order.createdAt || new Date(),
    paidAt: (order.paymentStatus || '').toLowerCase() === 'paid' ? (order.paidAt || order.paymentDate || null) : null,
    items,
    subtotal,
    shippingFee,
    discountAmount,
    totalAmount,
    paymentMethod: String(order.paymentMethod || 'payos').toUpperCase(),
    paymentStatus: order.paymentStatus || 'Pending',
    orderStatus: order.orderStatus || order.status || '',
    recipientName: order.recipientName || `${order.firstName || ''} ${order.lastName || ''}`.trim() || 'Khách hàng',
    phone: order.phone || '',
    address: fullAddress || order.address || '',
    email: order.email || '',
    eventType: extra.eventType || 'order_status',
    eventTitle: extra.eventTitle || '',
    cancelReason: extra.cancelReason ?? order.cancelReason ?? '',
    cancelledBy: extra.cancelledBy ?? order.cancelledBy ?? null,
    cancelledAt: extra.cancelledAt ?? order.cancelledAt ?? null,
    refundAmount: extra.refundAmount ?? order.refundAmount ?? 0,
    refundedAt: extra.refundedAt ?? order.refundedAt ?? null
  };
};

// Gửi thông báo đa kênh (Tin nhắn chat + Thông báo chuông + Email + Realtime) với khóa chống trùng eventKey
const dispatchOrderEvent = async ({
  order,
  eventKey,
  eventType,
  notificationType,
  eventTitle,
  chatText,
  notifMessage,
  emailSubject,
  emailSummaryHtml,
  sendChatMessage = true,
  sendEmail = true,
  extraSnapshot = {}
}) => {
  if (!order || !order.userId || order.userId === 'guest') {
    return { skipped: true, reason: 'guest_order' };
  }

  const ensured = await ensureCustomerConversation(order.userId);
  if (!ensured || !ensured.conv) return { skipped: true, reason: 'no_conversation' };
  const { conv, user } = ensured;

  const snapshot = await buildOrderSnapshot(order, {
    eventType,
    eventTitle,
    ...extraSnapshot
  });

  let createdMessage = null;
  if (sendChatMessage) {
    try {
      createdMessage = await Message.create({
        id: crypto.randomUUID(),
        conversationId: conv.id,
        senderId: 'system',
        senderName: 'Hệ thống VELMORA',
        senderRole: 'system',
        recipientId: order.userId,
        type: 'order',
        content: chatText,
        orderId: order.id,
        orderSnapshot: snapshot,
        eventKey: `msg:${eventKey}`,
        isRead: false,
        createdAt: new Date()
      });

      conv.lastMessageText = eventTitle;
      conv.lastMessageType = 'order';
      conv.lastMessageSenderRole = 'system';
      conv.lastMessageAt = createdMessage.createdAt;
      conv.unreadByCustomer = (conv.unreadByCustomer || 0) + 1;
      await conv.save();

      emitToUser(order.userId, 'chat:new_message', { message: createdMessage, conversation: conv });
      emitToStore('chat:new_message', { message: createdMessage, conversation: conv });
    } catch (err) {
      if (err && err.code === 11000) {
        // Sự kiện đã được xử lý trước đó -> chống trùng lặp tuyệt đối
        return { duplicate: true, eventKey };
      }
      throw err;
    }
  }

  // Tạo thông báo tại biểu tượng chuông (chống trùng theo eventKey)
  let createdNotif = null;
  try {
    createdNotif = await Notification.create({
      id: crypto.randomUUID(),
      recipientId: order.userId,
      recipientRole: 'customer',
      type: notificationType || 'order_status',
      title: eventTitle,
      message: notifMessage || chatText,
      link: sendChatMessage ? `/messages?conversation=${conv.id}` : '/orders',
      conversationId: conv.id,
      orderId: order.id,
      eventKey: `notif:${eventKey}`,
      isRead: false,
      createdAt: new Date()
    });
    emitToUser(order.userId, 'notification:new', { notification: createdNotif });
  } catch (err) {
    if (!err || err.code !== 11000) {
      console.error('[OrderEventService] Notification error:', err.message);
    }
  }

  // Gửi email thực tế (không làm hỏng luồng nếu SMTP chưa cấu hình hoặc lỗi mạng)
  let emailResult = null;
  if (sendEmail) {
    emailResult = await sendOrderEventEmail({
      customer: user,
      orderSnapshot: snapshot,
      conversationId: conv.id,
      eventKey,
      subject: emailSubject || `VELMORA - ${eventTitle} (${order.id})`,
      headline: eventTitle,
      summaryHtml: emailSummaryHtml || `<p>${chatText}</p>`
    }).catch((err) => {
      console.error('[OrderEventService] Email error:', err.message);
      return { sent: false, error: err.message };
    });
  }

  return {
    duplicate: false,
    message: createdMessage,
    notification: createdNotif,
    email: emailResult
  };
};

// 1. Khi đặt đơn mới (COD -> tin nhắn tiếp nhận chưa thanh toán; Online -> chỉ báo tạo đơn chờ thanh toán, KHÔNG xác nhận thanh toán)
const notifyOrderCreated = async (order) => {
  const isCod = String(order.paymentMethod || '').toLowerCase() === 'cod';
  if (isCod) {
    return dispatchOrderEvent({
      order,
      eventKey: `order_created_cod:${order.id}`,
      eventType: 'order_created_cod',
      notificationType: 'order_created',
      eventTitle: `Đã tiếp nhận đơn hàng COD ${order.id} (Chưa thanh toán)`,
      chatText: `VELMORA đã tiếp nhận đơn hàng ${order.id} (thanh toán khi nhận hàng - COD). Đơn hàng hiện đang ở trạng thái Chờ xác nhận và chưa phát sinh thanh toán.`,
      notifMessage: `Đơn hàng COD ${order.id} (${formatVnd(order.totalAmount)}) đã được tiếp nhận, đang chờ xác nhận.`,
      emailSubject: `VELMORA - Tiếp nhận đơn hàng COD ${order.id}`,
      emailSummaryHtml: `<p>Cảm ơn bạn đã đặt hàng tại <strong>VELMORA</strong>. Đơn hàng thanh toán khi nhận hàng (<strong>COD</strong>) của bạn đã được tiếp nhận và đang <strong>chờ cửa hàng xác nhận</strong>. Bạn sẽ thanh toán khi nhận hàng (hiện chưa phát sinh thanh toán).</p>`,
      sendChatMessage: true,
      sendEmail: true
    });
  }

  // Thanh toán trực tuyến mới tạo -> TUYỆT ĐỐI KHÔNG gửi xác nhận thanh toán thành công
  return dispatchOrderEvent({
    order,
    eventKey: `order_created_pending:${order.id}`,
    eventType: 'order_created_pending',
    notificationType: 'order_created',
    eventTitle: `Đơn hàng ${order.id} đang chờ thanh toán`,
    chatText: `Đơn hàng ${order.id} đã được tạo và đang chờ bạn hoàn tất thanh toán trong vòng 60 phút.`,
    notifMessage: `Đơn hàng ${order.id} (${formatVnd(order.totalAmount)}) đang chờ thanh toán trực tuyến.`,
    sendChatMessage: false,
    sendEmail: false
  });
};

// 2. Chỉ gọi khi đã xác minh thanh toán thành công (PayOS webhook hợp lệ / PayOS API xác minh PAID / COD thu tiền khi hoàn tất)
const notifyPaymentConfirmed = async (order, { transactionId = null, source = 'payos' } = {}) => {
  if ((order.paymentStatus || '').toLowerCase() !== 'paid') {
    return { skipped: true, reason: 'payment_not_paid' };
  }
  const isCod = source === 'cod' || String(order.paymentMethod || '').toLowerCase() === 'cod';
  const title = isCod
    ? `Xác nhận thanh toán COD thành công — ${order.id}`
    : `Xác nhận thanh toán thành công — ${order.id}`;
  const text = isCod
    ? `Đơn hàng ${order.id} đã được giao thành công và xác nhận thu tiền COD ${formatVnd(order.totalAmount)}. Cảm ơn bạn đã tin tưởng VELMORA!`
    : `Thanh toán cho đơn hàng ${order.id} với số tiền ${formatVnd(order.totalAmount)} đã được hệ thống xác minh thành công. Cửa hàng đang tiến hành chuẩn bị sản phẩm cho bạn!`;

  const paymentRes = await dispatchOrderEvent({
    order,
    eventKey: `payment_paid:${order.id}`,
    eventType: 'payment_paid',
    notificationType: 'payment_paid',
    eventTitle: title,
    chatText: text,
    notifMessage: `Thanh toán ${formatVnd(order.totalAmount)} cho đơn ${order.id} đã được xác nhận thành công.`,
    emailSubject: `VELMORA - Xác nhận thanh toán thành công đơn hàng ${order.id}`,
    emailSummaryHtml: `<p>${text}</p>`,
    sendChatMessage: true,
    sendEmail: true,
    extraSnapshot: { transactionId }
  });

  // Tự động tạo Hợp đồng mua bán trang sức điện tử CHỈ SAU KHI đơn hàng đã thanh toán thành công (Paid)
  await autoCreateContractForPaidOrder(order).catch((e) =>
    console.error('[Auto E-Contract Create Error]:', e.message)
  );

  return paymentRes;
};

// 3. Khi giao dịch thanh toán thất bại
const notifyPaymentFailed = async (order, reason = 'Giao dịch thanh toán trực tuyến không thành công.') => {
  return dispatchOrderEvent({
    order,
    eventKey: `payment_failed:${order.id}`,
    eventType: 'payment_failed',
    notificationType: 'payment_failed',
    eventTitle: `Thanh toán chưa thành công — ${order.id}`,
    chatText: `Giao dịch thanh toán cho đơn hàng ${order.id} chưa thành công (${reason}). Đơn hàng chưa phát sinh thanh toán.`,
    notifMessage: `Thanh toán đơn hàng ${order.id} thất bại: ${reason}`,
    emailSubject: `VELMORA - Giao dịch thanh toán không thành công (${order.id})`,
    emailSummaryHtml: `<p>Giao dịch thanh toán cho đơn hàng <strong>${order.id}</strong> không thành công (${reason}). Hiện chưa có khoản thanh toán nào được ghi nhận.</p>`,
    sendChatMessage: true,
    sendEmail: true,
    extraSnapshot: { cancelReason: reason }
  });
};

// 4. Khi trạng thái đơn hàng thay đổi
const notifyOrderStatusChanged = async (order, newStatus) => {
  const map = {
    'Chờ lấy hàng': {
      slug: 'cho_lay_hang',
      title: `Đơn hàng ${order.id} đã được xác nhận & đang chuẩn bị`,
      text: `Cửa hàng VELMORA đã xác nhận đơn hàng ${order.id} và đang chuẩn bị sản phẩm / chờ bàn giao cho đơn vị vận chuyển.`,
      subject: `VELMORA - Đơn hàng ${order.id} đã được xác nhận`
    },
    'Chờ giao hàng': {
      slug: 'cho_giao_hang',
      title: `Đơn hàng ${order.id} đang được giao đến bạn`,
      text: `Đơn hàng ${order.id} đã được bàn giao cho đơn vị vận chuyển và đang trên đường giao đến địa chỉ của bạn.`,
      subject: `VELMORA - Đơn hàng ${order.id} đang được giao`
    },
    'Hoàn tất': {
      slug: 'hoan_tat',
      title: `Đơn hàng ${order.id} đã giao thành công`,
      text: `Đơn hàng ${order.id} đã hoàn tất giao hàng. Cảm ơn quý khách đã mua sắm tại VELMORA — bạn có thể đánh giá sản phẩm ngay bây giờ!`,
      subject: `VELMORA - Đơn hàng ${order.id} giao thành công`
    }
  };
  const cfg = map[newStatus];
  if (!cfg) return { skipped: true, reason: 'unmapped_status' };

  return dispatchOrderEvent({
    order,
    eventKey: `order_status:${order.id}:${cfg.slug}`,
    eventType: `order_status_${cfg.slug}`,
    notificationType: 'order_status',
    eventTitle: cfg.title,
    chatText: cfg.text,
    notifMessage: cfg.text,
    emailSubject: cfg.subject,
    emailSummaryHtml: `<p>${cfg.text}</p>`,
    sendChatMessage: true,
    sendEmail: true
  });
};

// 5. Khi đơn hàng bị hủy (khách hủy / cửa hàng hủy / hệ thống hủy quá hạn 60 phút) + xử lý trạng thái hoàn tiền thực tế
const notifyOrderCancelled = async (order, { cancelledBy = 'customer', cancelReason = '', wasPaid = false, refundCompleted = false, refundAmount = 0 } = {}) => {
  const actorLabel =
    cancelledBy === 'admin'
      ? 'Cửa hàng VELMORA'
      : cancelledBy === 'system'
      ? 'Hệ thống (quá hạn 60 phút chưa thanh toán)'
      : 'Khách hàng';

  let paymentNote = 'Đơn hàng chưa phát sinh thanh toán thành công, không phát sinh giao dịch hoàn tiền.';
  if (wasPaid && refundCompleted && refundAmount > 0) {
    paymentNote = `Đơn hàng đã thanh toán trước đó. Hệ thống đã hoàn trả ${formatVnd(refundAmount)} về số dư tài khoản của bạn.`;
  } else if (wasPaid && !refundCompleted) {
    paymentNote = 'Đơn hàng đã thanh toán trước đó và đang được bộ phận chăm sóc khách hàng kiểm tra hoàn tiền.';
  }

  const reasonLine = cancelReason ? ` Lý do: ${cancelReason}.` : '';
  const chatText = `Đơn hàng ${order.id} đã bị hủy bởi ${actorLabel}.${reasonLine} ${paymentNote}`;

  const cancelRes = await dispatchOrderEvent({
    order,
    eventKey: `order_cancelled:${order.id}`,
    eventType: 'order_cancelled',
    notificationType: 'order_cancelled',
    eventTitle: `Đơn hàng ${order.id} đã bị hủy`,
    chatText,
    notifMessage: `Đơn hàng ${order.id} đã bị hủy (${actorLabel}). ${paymentNote}`,
    emailSubject: `VELMORA - Thông báo hủy đơn hàng ${order.id}`,
    emailSummaryHtml: `<p>Đơn hàng <strong>${order.id}</strong> đã chuyển sang trạng thái <strong>Hủy</strong>.</p><p><strong>Người thực hiện:</strong> ${actorLabel}${cancelReason ? `<br/><strong>Lý do:</strong> ${cancelReason}` : ''}<br/><strong>Thanh toán / Hoàn tiền:</strong> ${paymentNote}</p>`,
    sendChatMessage: true,
    sendEmail: true,
    extraSnapshot: {
      cancelledBy,
      cancelReason,
      cancelledAt: order.cancelledAt || new Date(),
      refundAmount: refundCompleted ? refundAmount : 0,
      refundedAt: refundCompleted ? (order.refundedAt || new Date()) : null
    }
  });

  // Đồng bộ an toàn hợp đồng điện tử nếu đơn hàng bị hủy (chưa ký -> hủy; đã ký -> lập phụ lục thanh lý, giữ nguyên bản gốc)
  await syncContractOnOrderCancelled(order, {
    cancelledBy,
    cancelReason,
    refundAmount: refundCompleted ? refundAmount : 0
  }).catch((e) => console.error('[Sync E-Contract Cancel Error]:', e.message));

  // Nếu thực sự đã hoàn tiền thành công vào tài khoản -> gửi thêm thông báo xác nhận hoàn tiền riêng biệt
  let refundRes = null;
  if (wasPaid && refundCompleted && refundAmount > 0) {
    refundRes = await dispatchOrderEvent({
      order,
      eventKey: `order_refunded:${order.id}`,
      eventType: 'order_refunded',
      notificationType: 'order_refunded',
      eventTitle: `Hoàn tiền thành công ${formatVnd(refundAmount)} — ${order.id}`,
      chatText: `VELMORA xác nhận đã hoàn tiền thành công số tiền ${formatVnd(refundAmount)} cho đơn hàng đã hủy ${order.id} vào ví tài khoản của bạn.`,
      notifMessage: `Đã hoàn ${formatVnd(refundAmount)} cho đơn hàng ${order.id} vào tài khoản của bạn.`,
      emailSubject: `VELMORA - Xác nhận hoàn tiền thành công đơn hàng ${order.id}`,
      emailSummaryHtml: `<p>Hệ thống đã hoàn tiền thành công <strong>${formatVnd(refundAmount)}</strong> cho đơn hàng <strong>${order.id}</strong> vào tài khoản của bạn.</p>`,
      sendChatMessage: true,
      sendEmail: true,
      extraSnapshot: {
        cancelledBy,
        cancelReason,
        refundAmount,
        refundedAt: order.refundedAt || new Date()
      }
    });
  }

  return { cancelRes, refundRes };
};

module.exports = {
  ensureCustomerConversation,
  buildOrderSnapshot,
  dispatchOrderEvent,
  notifyOrderCreated,
  notifyPaymentConfirmed,
  notifyPaymentFailed,
  notifyOrderStatusChanged,
  notifyOrderCancelled
};
