const Order = require('../models/Order');
const Cart = require('../models/Cart');
const Product = require('../models/Product');
const Promotion = require('../models/Promotion');
const UserVoucher = require('../models/UserVoucher');

// Helper: adjust variant stock (+delta restores, -delta deducts)
const adjustVariantStock = async (items, sign) => {
  for (const item of items) {
    if (!item.variantId && !item.productId) continue;
    const prod = item.variantId
      ? await Product.findOne({ 'variants.id': Number(item.variantId) })
      : await Product.findOne({ id: Number(item.productId) });
    if (!prod) continue;

    if (item.variantId) {
      const v = prod.variants.find(vr => Number(vr.id) === Number(item.variantId));
      if (v) {
        v.stockQuantity = Math.max(0, (v.stockQuantity || 0) + sign * Number(item.quantity));
        v.inStock = v.stockQuantity > 0;
      }
      prod.stockQuantity = prod.variants.reduce((s, vr) => s + (vr.stockQuantity || 0), 0);
    } else {
      prod.stockQuantity = Math.max(0, (prod.stockQuantity || 0) + sign * Number(item.quantity));
    }
    prod.inStock = prod.stockQuantity > 0;
    await prod.save();
  }
};

const User = require('../models/User');
const { emitToUser } = require('../utils/socketServer');
const {
  notifyOrderCreated,
  notifyPaymentConfirmed,
  notifyOrderStatusChanged,
  notifyOrderCancelled
} = require('../utils/orderEventService');
const PAYMENT_TIMEOUT_MS = 60 * 60 * 1000; // 60 phút (1 tiếng) chờ thanh toán

// Đồng bộ trạng thái & hạn thanh toán cho các đơn online chưa thanh toán, tự động hủy nếu quá 60 phút
const syncAndExpireOrders = async () => {
  const now = new Date();
  const pendingOnline = await Order.find({
    paymentStatus: { $nin: ['Paid', 'paid', 'Refunded', 'refunded', 'Failed', 'failed'] },
    orderStatus: { $in: ['Chờ thanh toán', 'Chờ xác nhận', 'Pending', 'pending'] }
  });

  for (const ord of pendingOnline) {
    let changed = false;
    const isOnline = (ord.paymentMethod || 'payos').toLowerCase() !== 'cod';
    if (isOnline && ord.orderStatus !== 'Chờ thanh toán') {
      ord.orderStatus = 'Chờ thanh toán';
      ord.status = 'Chờ thanh toán';
      changed = true;
    }
    if (isOnline && !ord.paymentExpiresAt) {
      const baseTime = ord.createdAt ? new Date(ord.createdAt).getTime() : now.getTime();
      ord.paymentExpiresAt = new Date(baseTime + PAYMENT_TIMEOUT_MS);
      changed = true;
    }
    let justExpired = false;
    if (ord.paymentExpiresAt && ord.paymentExpiresAt <= now) {
      await adjustVariantStock(ord.items || [], +1);
      ord.orderStatus = 'Hủy';
      ord.status = 'Hủy';
      ord.paymentStatus = 'Failed';
      ord.cancelledBy = 'system';
      ord.cancelReason = 'Quá thời hạn 60 phút chưa hoàn tất thanh toán';
      ord.cancelledAt = now;
      changed = true;
      justExpired = true;
    }
    if (changed) await ord.save();
    if (justExpired) {
      await notifyOrderCancelled(ord, {
        cancelledBy: 'system',
        cancelReason: ord.cancelReason,
        wasPaid: false,
        refundCompleted: false
      }).catch((e) => console.error('[Expire Order Notify Error]:', e.message));
    }
  }
};
exports.expireOverdueOrders = syncAndExpireOrders;

// Hoàn tiền về tài khoản khách hàng khi hủy đơn đã thanh toán
const refundPaidOrderToUser = async (order) => {
  if ((order.paymentStatus || '').toLowerCase() !== 'paid') return 0;
  const amount = Number(order.totalAmount || order.total || 0);
  if (amount > 0 && order.userId && order.userId !== 'guest') {
    await User.findOneAndUpdate(
      { id: order.userId },
      { $inc: { walletBalance: amount } }
    );
  }
  order.paymentStatus = 'Refunded';
  order.refundAmount = amount;
  order.refundedAt = new Date();
  return amount;
};

// GET /api/orders (Admin)
exports.getAllOrders = async (req, res) => {
  try {
    await syncAndExpireOrders();
    const { search } = req.query;
    let query = {};
    if (search && typeof search === 'string' && search.trim()) {
      const s = search.trim();
      const rx = { $regex: s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), $options: 'i' };
      query.$or = [
        { id: rx },
        { firstName: rx },
        { lastName: rx },
        { recipientName: rx },
        { email: rx },
        { phone: rx }
      ];
    }
    const orders = await Order.find(query).sort({ createdAt: -1 });
    res.json(orders.map(o => ({
      id: o.id,
      firstName: o.firstName || '',
      lastName: o.lastName || '',
      email: o.email || '',
      phone: o.phone || '',
      totalAmount: o.totalAmount,
      orderStatus: o.orderStatus || o.status,
      paymentStatus: o.paymentStatus,
      paymentMethod: o.paymentMethod,
      createdAt: o.createdAt,
      items: o.items || []
    })));
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
};

// GET /api/orders/my-orders
exports.getMyOrders = async (req, res) => {
  try {
    await syncAndExpireOrders();
    const orders = await Order.find({ userId: req.user.id }).sort({ createdAt: -1 });
    const prodIds = [...new Set(orders.flatMap(o => (o.items || []).map(i => Number(i.productId)).filter(Boolean)))];
    const products = prodIds.length ? await Product.find({ id: { $in: prodIds } }) : [];
    const prodMap = new Map(products.map(p => [Number(p.id), p]));

    const result = orders.map(o => {
      const isPaid = (o.paymentStatus || '').toLowerCase() === 'paid';
      return {
        id: o.id,
        totalAmount: o.totalAmount,
        orderStatus: o.orderStatus || o.status,
        paymentStatus: o.paymentStatus,
        paymentMethod: o.paymentMethod,
        shippingMethod: o.shippingMethod,
        createdAt: o.createdAt,
        paidAt: isPaid ? (o.paidAt || o.paymentDate || null) : null,
        paymentExpiresAt: o.paymentExpiresAt || null,
        recipientName: o.recipientName || `${o.firstName || ''} ${o.lastName || ''}`.trim(),
        email: o.email || '',
        phone: o.phone || '',
        address: o.address || '',
        company: o.company || '',
        apartment: o.apartment || '',
        city: o.city || '',
        country: o.country || '',
        postalCode: o.postalCode || '',
        items: (o.items || []).map(i => {
          const p = prodMap.get(Number(i.productId));
          return {
            productName: p?.name || i.product?.name || 'Sản phẩm',
            productImage: (p?.images && p.images[0]) || (i.product?.images && i.product.images[0]) || '',
            quantity: i.quantity,
            size: i.size,
            price: i.priceAtPurchase ?? p?.price ?? i.product?.price ?? 0
          };
        })
      };
    });
    res.json(result);
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
};

// GET /api/orders/:id (Owner or Admin — IDOR protection)
exports.getOrderDetails = async (req, res) => {
  try {
    await syncAndExpireOrders();
    const order = await Order.findOne({ id: req.params.id });
    if (!order) return res.status(404).json({ message: 'Không tìm thấy đơn hàng' });
    if (req.user.role !== 'admin' && order.userId !== req.user.id) {
      return res.status(403).json({ message: 'Bạn không có quyền xem đơn hàng này' });
    }
    res.json(order);
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
};

// POST /api/orders/place-order (Tính giá độc lập tại server, trừ tồn kho, áp mã giảm giá)
exports.placeOrder = async (req, res) => {
  try {
    const userId = req.user ? req.user.id : null;
    const dto = req.body || {};
    const rawItems = Array.isArray(dto.items) ? dto.items : [];
    if (rawItems.length === 0) {
      return res.status(400).json({ message: 'Đơn hàng phải có ít nhất 1 sản phẩm.' });
    }

    const now = new Date();
    const pad = (n) => String(n).padStart(2, '0');
    const datePart = `${String(now.getFullYear()).slice(-2)}${pad(now.getMonth() + 1)}${pad(now.getDate())}`;
    const orderId = `ORD-${datePart}${Math.floor(1000 + Math.random() * 9000)}`;

    const ship = dto.shipping || {};
    const rawPhone = String(dto.phone ?? ship.phone ?? (req.user ? req.user.phone : '') ?? '').trim();
    if (!/^\d{10}$/.test(rawPhone)) {
      return res.status(400).json({ message: 'Số điện thoại nhận hàng phải gồm đúng 10 chữ số (VD: 0912345678).' });
    }
    const fullRecipient = (dto.recipientName || `${ship.firstName || ''} ${ship.lastName || ''}`.trim() || (req.user ? req.user.fullName : 'Khách hàng')).trim();
    const parts = fullRecipient.split(/\s+/);
    let firstName = fullRecipient;
    let lastName = '';
    if (parts.length > 1) {
      lastName = parts.pop();
      firstName = parts.join(' ');
    }

    let subtotal = 0;
    const orderItems = [];
    const orderedVariantIds = [];
    const orderedCartItemIds = [];
    const orderedProductIds = [];

    for (let idx = 0; idx < rawItems.length; idx++) {
      const it = rawItems[idx];
      const qty = Math.max(1, Number(it.quantity) || 1);
      const variantId = Number(it.productVariantId || it.variantId || 0);
      const productId = Number(it.productId || it.product?.id || 0);
      const requestedSize = String(it.size || '').trim().toLowerCase();
      if (it.cartItemId && Number(it.cartItemId) > 0) {
        orderedCartItemIds.push(Number(it.cartItemId));
      }

      let prod = null;
      let variant = null;
      if (variantId > 0) {
        prod = await Product.findOne({ 'variants.id': variantId });
        if (prod) variant = prod.variants.find(v => Number(v.id) === variantId);
      }
      if (!prod && productId > 0) {
        prod = await Product.findOne({ id: productId });
        if (prod && prod.variants && prod.variants.length > 0) {
          variant =
            (requestedSize && prod.variants.find(v => String(v.size || '').trim().toLowerCase() === requestedSize)) ||
            prod.variants.find(v => (Number(v.stockQuantity) || 0) >= qty) ||
            prod.variants[0];
        }
      }

      if (!prod) {
        return res.status(400).send(`Sản phẩm (Variant ID: ${variantId}) không tồn tại.`);
      }
      orderedProductIds.push(Number(prod.id));

      const availableStock = variant ? (variant.stockQuantity || 0) : (prod.stockQuantity || 0);
      if (availableStock < qty) {
        return res.status(400).send(`Sản phẩm ${prod.name}${variant ? ` (Size: ${variant.size})` : ''} không đủ tồn kho.`);
      }

      const unitPrice = (variant && variant.price > 0) ? variant.price : prod.price;
      subtotal += unitPrice * qty;

      if (variant) {
        variant.stockQuantity -= qty;
        variant.inStock = variant.stockQuantity > 0;
        prod.stockQuantity = prod.variants.reduce((s, v) => s + (v.stockQuantity || 0), 0);
        orderedVariantIds.push(Number(variant.id));
      } else {
        prod.stockQuantity = Math.max(0, (prod.stockQuantity || 0) - qty);
      }
      prod.inStock = prod.stockQuantity > 0;
      await prod.save();

      orderItems.push({
        id: idx + 1,
        orderId,
        productId: prod.id,
        variantId: variant ? variant.id : null,
        quantity: qty,
        size: variant ? variant.size : (it.size || null),
        priceAtPurchase: unitPrice,
        product: {
          id: prod.id,
          name: prod.name,
          price: unitPrice,
          images: prod.images || []
        }
      });
    }

    // Shipping fee calculated server-side (miễn phí chỉ áp dụng cho đơn từ 200.000đ trở lên)
    const FREE_SHIPPING_THRESHOLD = 200000;
    const shipMethod = (dto.shippingMethod || 'standard').toLowerCase();
    let shippingFee = 30000;
    if (shipMethod.includes('express')) shippingFee = 60000;
    else if (shipMethod === 'standard') shippingFee = 30000;
    else if (shipMethod === 'free') shippingFee = subtotal >= FREE_SHIPPING_THRESHOLD ? 0 : 30000;

    // Discount calculated and strictly validated server-side (không tin dữ liệu giảm giá từ Frontend)
    let discountAmount = 0;
    let appliedDiscountCode = null;
    if (dto.discountCode && typeof dto.discountCode === 'string' && dto.discountCode.trim()) {
      const code = dto.discountCode.trim();
      const promo = await Promotion.findOne({
        code: { $regex: `^${code.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`, $options: 'i' },
        isActive: true
      });
      if (!promo) {
        await adjustVariantStock(orderItems, +1);
        return res.status(400).json({ message: 'Mã ưu đãi không tồn tại hoặc đã bị vô hiệu hóa.' });
      }
      if (promo.startDate && now < new Date(promo.startDate)) {
        await adjustVariantStock(orderItems, +1);
        return res.status(400).json({ message: 'Mã ưu đãi chưa đến thời gian áp dụng.' });
      }
      if (promo.endDate && now > new Date(promo.endDate)) {
        await adjustVariantStock(orderItems, +1);
        return res.status(400).json({ message: 'Mã ưu đãi đã hết hạn sử dụng.' });
      }
      if (promo.usageLimit && (promo.usedCount || 0) >= Number(promo.usageLimit)) {
        await adjustVariantStock(orderItems, +1);
        return res.status(400).json({ message: 'Mã ưu đãi đã hết lượt sử dụng.' });
      }
      if (promo.minOrderAmount && subtotal < Number(promo.minOrderAmount)) {
        await adjustVariantStock(orderItems, +1);
        return res.status(400).json({
          message: `Đơn hàng chưa đạt giá trị tối thiểu (${Number(promo.minOrderAmount).toLocaleString('vi-VN')}₫) để áp dụng mã này.`
        });
      }
      if (userId) {
        const uv = await UserVoucher.findOne({ userId, promotionId: promo.id });
        if (uv && uv.isUsed) {
          await adjustVariantStock(orderItems, +1);
          return res.status(400).json({ message: 'Bạn đã sử dụng mã ưu đãi này rồi.' });
        }
      }

      let disc = subtotal * (promo.discount / 100);
      if (promo.maxDiscountAmount && disc > promo.maxDiscountAmount) {
        disc = promo.maxDiscountAmount;
      }
      discountAmount = Math.round(disc);
      appliedDiscountCode = promo.code;
      // Chỉ tăng usedCount đúng 1 lần duy nhất tại placeOrder và đánh dấu UserVoucher đã dùng (tránh trừ đúp 2 lượt)
      promo.usedCount = (promo.usedCount || 0) + 1;
      await promo.save();
      if (userId) {
        const uv = await UserVoucher.findOne({ userId, promotionId: promo.id });
        if (uv && !uv.isUsed) {
          uv.isUsed = true;
          uv.usedAt = new Date();
          await uv.save();
          emitToUser(userId, 'voucher:sync', { promotionId: promo.id, isUsed: true });
        }
      }
    }

    const totalAmount = Math.max(0, subtotal + shippingFee - discountAmount);

    const payMethod = (dto.paymentMethod || 'payos').toLowerCase();
    const isOnlinePayment = payMethod !== 'cod';
    const initialStatus = isOnlinePayment ? 'Chờ thanh toán' : 'Chờ xác nhận';

    const newOrder = await Order.create({
      id: orderId,
      userId: userId || 'guest',
      date: now.toISOString(),
      createdAt: now,
      paymentExpiresAt: isOnlinePayment ? new Date(now.getTime() + PAYMENT_TIMEOUT_MS) : null,
      recipientName: fullRecipient,
      firstName,
      lastName,
      email: dto.email || ship.email || (req.user ? req.user.email : ''),
      phone: rawPhone,
      company: dto.company || ship.company || '',
      address: dto.address || ship.address || '',
      apartment: dto.apartment || ship.apartment || '',
      city: dto.city || ship.city || '',
      country: dto.country || ship.country || 'Vietnam',
      postalCode: dto.postalCode || ship.postalCode || '',
      shippingMethod: dto.shippingMethod || 'free',
      shippingFee,
      paymentMethod: dto.paymentMethod || 'payos',
      paymentStatus: 'Pending',
      orderStatus: initialStatus,
      status: initialStatus,
      discountCode: appliedDiscountCode,
      discountAmount,
      total: totalAmount,
      totalAmount,
      items: orderItems
    });

    // Remove ordered items from user's cart
    if (userId && (orderedVariantIds.length > 0 || orderedCartItemIds.length > 0)) {
      const cart = await Cart.findOne({ userId });
      if (cart) {
        cart.items = cart.items.filter(ci =>
          !orderedCartItemIds.includes(Number(ci.id)) &&
          !orderedVariantIds.includes(Number(ci.variantId))
        );
        await cart.save();
      }
    }

    // Gửi thông báo tạo đơn (COD -> tin nhắn tiếp nhận chưa thanh toán; Online -> chỉ báo chờ thanh toán)
    await notifyOrderCreated(newOrder).catch((e) => console.error('[PlaceOrder Notify Error]:', e.message));

    res.status(200).json({ orderId: newOrder.id, total: newOrder.totalAmount });
  } catch (err) {
    res.status(500).send('Lỗi máy chủ khi xử lý đơn hàng: ' + err.message);
  }
};

// Chuẩn hóa trạng thái cũ (tiếng Anh) sang tiếng Việt và khóa luồng chuyển trạng thái 1 chiều chuẩn thực tế
const normalizeOrderStatus = (raw) => {
  const s = String(raw || '').trim();
  const map = {
    Pending: 'Chờ xác nhận',
    pending: 'Chờ xác nhận',
    Confirmed: 'Chờ lấy hàng',
    Processing: 'Chờ lấy hàng',
    Shipping: 'Chờ giao hàng',
    Completed: 'Hoàn tất',
    completed: 'Hoàn tất',
    Cancelled: 'Hủy',
    cancelled: 'Hủy'
  };
  return map[s] || s;
};

const ALLOWED_ORDER_TRANSITIONS = {
  'Chờ thanh toán': ['Hủy'],
  'Chờ xác nhận': ['Chờ lấy hàng', 'Hủy'],
  'Chờ lấy hàng': ['Chờ giao hàng', 'Hủy'],
  'Chờ giao hàng': ['Hoàn tất', 'Hủy'],
  'Hoàn tất': [],
  'Hủy': []
};

// PATCH /api/orders/:id/status (Admin) & PUT /api/orders/:id
exports.updateOrderStatus = async (req, res) => {
  try {
    const newStatus = normalizeOrderStatus(req.body.status || req.body.orderStatus);
    const allowedStatuses = ['Chờ thanh toán', 'Chờ xác nhận', 'Chờ lấy hàng', 'Chờ giao hàng', 'Hoàn tất', 'Hủy'];
    if (!allowedStatuses.includes(newStatus)) {
      return res.status(400).json({ message: 'Trạng thái không hợp lệ: ' + newStatus });
    }

    const order = await Order.findOne({ id: req.params.id });
    if (!order) return res.status(404).json({ message: 'Đơn hàng không tồn tại' });

    const prevStatus = normalizeOrderStatus(order.orderStatus || order.status);
    const wasPaid = (order.paymentStatus || '').toLowerCase() === 'paid';
    const isCod = (order.paymentMethod || '').toLowerCase() === 'cod';
    const cancelReason = typeof req.body.reason === 'string' ? req.body.reason.trim() : '';

    if (newStatus === prevStatus) {
      return res.json({ message: 'Trạng thái đơn hàng không thay đổi', status: order.orderStatus, paymentStatus: order.paymentStatus });
    }

    // Khóa cứng đơn đã kết thúc (Hoàn tất / Hủy)
    if (prevStatus === 'Hoàn tất' || prevStatus === 'Hủy') {
      return res.status(400).json({
        message: `Đơn hàng đã ở trạng thái kết thúc (${prevStatus}), không thể thay đổi trạng thái nữa.`
      });
    }

    // Bảo vệ logic thanh toán online: không cho phép chuyển đơn PayOS chưa thanh toán sang bước tiếp theo
    if (!isCod && !wasPaid && newStatus !== 'Hủy') {
      return res.status(400).json({
        message: 'Đơn hàng thanh toán trực tuyến chưa được cổng PayOS xác nhận thanh toán, chỉ có thể giữ Chờ thanh toán hoặc Hủy.'
      });
    }

    // Kiểm tra máy trạng thái 1 chiều (cấm lùi trạng thái, cấm nhảy cóc)
    const allowedNext = ALLOWED_ORDER_TRANSITIONS[prevStatus] || [];
    if (!allowedNext.includes(newStatus)) {
      return res.status(400).json({
        message: `Không thể chuyển trạng thái từ "${prevStatus}" sang "${newStatus}". Chỉ cho phép chuyển theo đúng trình tự một chiều (${allowedNext.join(' hoặc ')}).`
      });
    }

    if (newStatus === 'Hủy' && prevStatus !== 'Hủy') {
      await adjustVariantStock(order.items || [], +1);
    }

    let refunded = 0;
    let codJustPaid = false;
    if (newStatus === 'Hoàn tất') {
      if (order.paymentStatus !== 'Paid') {
        order.paymentStatus = 'Paid';
        order.paidAt = new Date();
        order.paymentDate = order.paidAt;
        if (isCod) codJustPaid = true;
      }
    } else if (['Chờ lấy hàng', 'Chờ giao hàng'].includes(newStatus)) {
      // Đơn COD thu tiền khi giao xong; đơn online đã được chặn ở trên nếu chưa Paid -> không tự ép Paid
    } else if (newStatus === 'Hủy') {
      order.cancelledBy = 'admin';
      order.cancelReason = cancelReason || 'Đơn hàng được hủy bởi cửa hàng VELMORA';
      order.cancelledAt = new Date();
      if (wasPaid) {
        refunded = await refundPaidOrderToUser(order);
      } else {
        order.paymentStatus = 'Failed';
      }
    } else if (newStatus === 'Chờ xác nhận' || newStatus === 'Chờ thanh toán') {
      order.paymentStatus = 'Pending';
    }

    order.orderStatus = newStatus;
    order.status = newStatus;
    await order.save();

    if (newStatus === 'Hủy' && prevStatus !== 'Hủy') {
      await notifyOrderCancelled(order, {
        cancelledBy: 'admin',
        cancelReason: order.cancelReason,
        wasPaid,
        refundCompleted: refunded > 0,
        refundAmount: refunded
      }).catch((e) => console.error('[Admin Cancel Notify Error]:', e.message));
    } else if (newStatus !== prevStatus) {
      if (codJustPaid) {
        await notifyPaymentConfirmed(order, { source: 'cod' }).catch(() => {});
      }
      await notifyOrderStatusChanged(order, newStatus).catch((e) => console.error('[Order Status Notify Error]:', e.message));
    }

    res.json({ message: 'Cập nhật trạng thái thành công', status: order.orderStatus, paymentStatus: order.paymentStatus });
  } catch (err) {
    res.status(400).json({ message: err.message });
  }
};

// PATCH /api/orders/:id/receive (Customer)
exports.markOrderAsReceived = async (req, res) => {
  try {
    const order = await Order.findOne({ id: req.params.id });
    if (!order) return res.status(404).json({ message: 'Đơn hàng không tồn tại' });
    if (order.userId !== req.user.id) return res.status(403).json({ message: 'Không có quyền thao tác' });
    if (order.orderStatus !== 'Chờ giao hàng') {
      return res.status(400).json({ message: 'Chỉ có thể xác nhận nhận hàng khi đơn đang được giao' });
    }

    const wasPaid = (order.paymentStatus || '').toLowerCase() === 'paid';
    const isCod = (order.paymentMethod || '').toLowerCase() === 'cod';
    order.orderStatus = 'Hoàn tất';
    order.status = 'Hoàn tất';
    if (!wasPaid) {
      order.paymentStatus = 'Paid';
      order.paidAt = new Date();
      order.paymentDate = order.paidAt;
    }
    await order.save();

    if (!wasPaid && isCod) {
      await notifyPaymentConfirmed(order, { source: 'cod' }).catch(() => {});
    }
    await notifyOrderStatusChanged(order, 'Hoàn tất').catch(() => {});

    res.json({ message: 'Cập nhật trạng thái thành công', status: order.orderStatus, paymentStatus: order.paymentStatus });
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
};

// PATCH /api/orders/:id/cancel (Customer)
exports.cancelOrder = async (req, res) => {
  try {
    const order = await Order.findOne({ id: req.params.id });
    if (!order) return res.status(404).json({ message: 'Đơn hàng không tồn tại' });
    if (order.userId !== req.user.id) return res.status(403).json({ message: 'Không có quyền thao tác' });
    if (order.orderStatus === 'Hủy') {
      return res.status(400).json({ message: 'Đơn hàng đã ở trạng thái hủy' });
    }
    if (order.orderStatus === 'Hoàn tất') {
      return res.status(400).json({ message: 'Không thể hủy đơn đã hoàn tất' });
    }
    if (order.orderStatus === 'Chờ giao hàng') {
      return res.status(400).json({
        message: 'Đơn hàng đang được giao đến bạn, không thể tự hủy. Vui lòng liên hệ cửa hàng để được hỗ trợ.'
      });
    }

    await adjustVariantStock(order.items || [], +1);

    const wasPaid = (order.paymentStatus || '').toLowerCase() === 'paid';
    const cancelReason = typeof req.body?.reason === 'string' ? req.body.reason.trim() : '';

    let refunded = 0;
    if (wasPaid) {
      refunded = await refundPaidOrderToUser(order);
    } else {
      order.paymentStatus = 'Failed';
    }

    order.orderStatus = 'Hủy';
    order.status = 'Hủy';
    order.cancelledBy = 'customer';
    order.cancelReason = cancelReason || 'Khách hàng yêu cầu hủy đơn';
    order.cancelledAt = new Date();
    await order.save();

    await notifyOrderCancelled(order, {
      cancelledBy: 'customer',
      cancelReason: order.cancelReason,
      wasPaid,
      refundCompleted: refunded > 0,
      refundAmount: refunded
    }).catch((e) => console.error('[Customer Cancel Notify Error]:', e.message));

    res.json({
      message: refunded > 0
        ? `Đã hủy đơn hàng và hoàn lại ${refunded.toLocaleString('vi-VN')}₫ vào tài khoản của bạn.`
        : 'Đã hủy đơn hàng',
      status: order.orderStatus,
      paymentStatus: order.paymentStatus,
      refundAmount: refunded
    });
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
};
