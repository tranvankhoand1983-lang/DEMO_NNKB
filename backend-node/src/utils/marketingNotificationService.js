const crypto = require('crypto');
const User = require('../models/User');
const Promotion = require('../models/Promotion');
const UserVoucher = require('../models/UserVoucher');
const Notification = require('../models/Notification');
const { emitToUser } = require('./socketServer');

const formatVnd = (n) => `${new Intl.NumberFormat('vi-VN').format(Math.round(Number(n) || 0))}₫`;
const formatDateVn = (d) => {
  if (!d) return 'Không giới hạn';
  try {
    return new Date(d).toLocaleDateString('vi-VN');
  } catch {
    return '';
  }
};

// Kiểm tra mã ưu đãi có hợp lệ công khai cho khách hàng hay không
const isPromotionEligibleForCustomers = (promo) => {
  if (!promo || !promo.isActive || promo.isVisible === false) return false;
  const now = new Date();
  if (promo.endDate && now > new Date(promo.endDate)) return false;
  if (promo.usageLimit && (promo.usedCount || 0) >= promo.usageLimit) return false;
  return true;
};

// 7.1 Thông báo khi Admin tạo hoặc kích hoạt công khai mã ưu đãi mới
const notifyNewPromotion = async (promo) => {
  if (!isPromotionEligibleForCustomers(promo)) {
    return { notified: 0, skipped: true, reason: 'promotion_not_eligible' };
  }

  const customers = await User.find(
    { role: 'customer', isActive: { $ne: false } },
    { id: 1 }
  ).lean();

  if (!customers.length) return { notified: 0 };

  const minCond = promo.minOrderAmount > 0 ? ` · Đơn từ ${formatVnd(promo.minOrderAmount)}` : '';
  const expiryText = promo.endDate ? ` · HSD: ${formatDateVn(promo.endDate)}` : '';
  const title = `Ưu đãi mới: ${promo.name} (-${promo.discount}%)`;
  const message = `Mã ${promo.code} giảm ${promo.discount}%${minCond}${expiryText}. Bấm Lưu ngay để dùng khi thanh toán!`;
  const link = `/?openVoucher=available&promoId=${promo.id}`;

  let notified = 0;
  for (const c of customers) {
    const eventKey = `promo_new:${promo.id}:${c.id}`;
    try {
      const notif = await Notification.create({
        id: crypto.randomUUID(),
        recipientId: c.id,
        recipientRole: 'customer',
        type: 'promotion_new',
        title,
        message,
        link,
        promotionId: promo.id,
        eventKey,
        isRead: false,
        createdAt: new Date()
      });
      emitToUser(c.id, 'notification:new', { notification: notif });
      notified++;
    } catch (err) {
      if (!err || err.code !== 11000) {
        console.error('[MarketingNotif] notifyNewPromotion error:', err.message);
      }
    }
  }
  return { notified };
};

// 7.2 Tự động nhắc các mã ưu đãi KHÁCH ĐÃ LƯU còn <= 24 giờ sẽ hết hạn (không gửi lặp, không gửi mã chưa lưu/đã dùng/đã hủy)
const checkExpiringSavedVouchers = async () => {
  const now = new Date();
  const in24h = new Date(now.getTime() + 24 * 60 * 60 * 1000);

  const expiringPromos = await Promotion.find({
    isActive: true,
    endDate: { $gt: now, $lte: in24h }
  }).lean();

  if (!expiringPromos.length) return { notified: 0 };

  const promoMap = new Map(expiringPromos.map((p) => [Number(p.id), p]));
  const promoIds = expiringPromos.map((p) => Number(p.id));

  // Chỉ lấy mã mà khách hàng ĐÃ LƯU và CHƯA SỬ DỤNG
  const savedList = await UserVoucher.find({
    promotionId: { $in: promoIds },
    isUsed: { $ne: true }
  }).lean();

  if (!savedList.length) return { notified: 0 };

  const userIds = [...new Set(savedList.map((uv) => uv.userId))];
  const activeUsers = await User.find(
    { id: { $in: userIds }, isActive: { $ne: false } },
    { id: 1 }
  ).lean();
  const activeUserSet = new Set(activeUsers.map((u) => u.id));

  let notified = 0;
  for (const uv of savedList) {
    if (!activeUserSet.has(uv.userId)) continue;
    const promo = promoMap.get(Number(uv.promotionId));
    if (!promo) continue;
    if (promo.usageLimit && (promo.usedCount || 0) >= promo.usageLimit) continue;

    // Gắn mốc endDate.getTime() vào eventKey:
    // - Cùng hạn -> tuyệt đối không gửi lặp
    // - Nếu Admin gia hạn / đổi thời hạn -> tự động có lịch nhắc mới cho hạn mới
    const expiryStamp = new Date(promo.endDate).getTime();
    const hoursLeft = Math.max(1, Math.ceil((expiryStamp - now.getTime()) / (60 * 60 * 1000)));
    const eventKey = `promo_expiring:${promo.id}:${expiryStamp}:${uv.userId}`;

    const title = `Mã ưu đãi ${promo.code} sắp hết hạn!`;
    const message = `Mã ${promo.code} (${promo.name}, giảm ${promo.discount}%) bạn đã lưu chỉ còn khoảng ${hoursLeft} giờ nữa sẽ hết hạn (${new Date(promo.endDate).toLocaleString('vi-VN')}). Hãy sử dụng ngay!`;
    const link = `/?openVoucher=mine&promoId=${promo.id}`;

    try {
      const notif = await Notification.create({
        id: crypto.randomUUID(),
        recipientId: uv.userId,
        recipientRole: 'customer',
        type: 'promotion_expiring',
        title,
        message,
        link,
        promotionId: promo.id,
        eventKey,
        isRead: false,
        createdAt: new Date()
      });
      emitToUser(uv.userId, 'notification:new', { notification: notif });
      notified++;
    } catch (err) {
      if (!err || err.code !== 11000) {
        console.error('[MarketingNotif] checkExpiringSavedVouchers error:', err.message);
      }
    }
  }
  return { notified };
};

// 7.3 Thông báo khi Admin thêm sản phẩm mới công khai (có tên, giá & hình ảnh đại diện, không trùng)
const notifyNewProduct = async (product) => {
  if (!product || !product.id || !product.name) return { notified: 0, skipped: true };
  // Không gửi thông báo cho sản phẩm chưa sẵn sàng công khai (hết hàng / không có giá hợp lệ)
  if (product.inStock === false || Number(product.price || 0) <= 0) {
    return { notified: 0, skipped: true, reason: 'product_not_public' };
  }

  const customers = await User.find(
    { role: 'customer', isActive: { $ne: false } },
    { id: 1 }
  ).lean();
  if (!customers.length) return { notified: 0 };

  const thumb = (Array.isArray(product.images) && product.images[0]) || null;
  const title = `Sản phẩm mới ra mắt: ${product.name}`;
  const message = `VELMORA vừa ra mắt ${product.name} với giá ${formatVnd(product.price)}. Nhấn để khám phá chi tiết ngay!`;
  const link = `/products/${product.id}`;

  let notified = 0;
  for (const c of customers) {
    const eventKey = `prod_new:${product.id}:${c.id}`;
    try {
      const notif = await Notification.create({
        id: crypto.randomUUID(),
        recipientId: c.id,
        recipientRole: 'customer',
        type: 'product_new',
        title,
        message,
        link,
        productId: product.id,
        imageUrl: thumb,
        eventKey,
        isRead: false,
        createdAt: new Date()
      });
      emitToUser(c.id, 'notification:new', { notification: notif });
      notified++;
    } catch (err) {
      if (!err || err.code !== 11000) {
        console.error('[MarketingNotif] notifyNewProduct error:', err.message);
      }
    }
  }
  return { notified };
};

module.exports = {
  isPromotionEligibleForCustomers,
  notifyNewPromotion,
  checkExpiringSavedVouchers,
  notifyNewProduct
};
