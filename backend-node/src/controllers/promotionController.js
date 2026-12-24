const Promotion = require('../models/Promotion');
const UserVoucher = require('../models/UserVoucher');
const { emitToUser, getIO } = require('../utils/socketServer');
const {
  notifyNewPromotion,
  checkExpiringSavedVouchers
} = require('../utils/marketingNotificationService');

const removeDiacritics = (text = '') =>
  text.normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/đ/g, 'd').replace(/Đ/g, 'D');

const normalizePromoDate = (val, isEnd = false) => {
  if (val === null || val === '') return null;
  if (typeof val === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(val.trim())) {
    // Ngày từ input type="date" luôn hiểu theo giờ Việt Nam (GMT+7): bắt đầu 00:00:00, kết thúc 23:59:59
    return new Date(`${val.trim()}T${isEnd ? '23:59:59' : '00:00:00'}+07:00`);
  }
  return val;
};

const pickPromotionFields = (body = {}) => {
  const allowed = [
    'name',
    'code',
    'discount',
    'startDate',
    'endDate',
    'usageLimit',
    'minOrderAmount',
    'maxDiscountAmount',
    'description',
    'imageUrl',
    'isActive',
    'isVisible'
  ];
  const out = {};
  for (const k of allowed) {
    if (body[k] !== undefined) {
      if (k === 'startDate') out[k] = normalizePromoDate(body[k], false);
      else if (k === 'endDate') out[k] = normalizePromoDate(body[k], true);
      else out[k] = body[k];
    }
  }
  return out;
};

// GET /api/promotions
exports.getPromotions = async (req, res) => {
  try {
    const { search } = req.query;
    let query = {};
    if (search && typeof search === 'string' && search.trim()) {
      const rx = { $regex: search.trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), $options: 'i' };
      query.$or = [{ name: rx }, { code: rx }, { description: rx }];
    }
    const promos = await Promotion.find(query).sort({ createdAt: -1 });
    res.json(promos);
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
};

// GET /api/promotions/:id
exports.getPromotionById = async (req, res) => {
  try {
    const promo = await Promotion.findOne({ id: Number(req.params.id) });
    if (!promo) return res.status(404).json({ message: 'Không tìm thấy khuyến mãi' });
    res.json(promo);
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
};

// GET /api/promotions/available
exports.getAvailablePromotions = async (req, res) => {
  try {
    const now = new Date();
    const userId = req.user ? req.user.id : null;

    const allPromos = await Promotion.find({ isActive: true, isVisible: true }).sort({ createdAt: -1 });
    const promos = allPromos.filter((p) => {
      if (p.startDate && now < new Date(p.startDate)) return false;
      if (p.endDate && now > new Date(p.endDate)) return false;
      if (p.usageLimit && (p.usedCount || 0) >= p.usageLimit) return false;
      return true;
    });

    const userVoucherMap = new Map();
    if (userId) {
      const uvs = await UserVoucher.find({ userId }).lean();
      for (const uv of uvs) userVoucherMap.set(Number(uv.promotionId), uv);
    }

    const result = promos.map((p) => {
      const uv = userVoucherMap.get(Number(p.id));
      return {
        id: p.id,
        name: p.name,
        code: p.code,
        discount: p.discount,
        startDate: p.startDate,
        endDate: p.endDate,
        usageLimit: p.usageLimit,
        usedCount: p.usedCount,
        minOrderAmount: p.minOrderAmount,
        maxDiscountAmount: p.maxDiscountAmount,
        description: p.description,
        imageUrl: p.imageUrl,
        isActive: Boolean(p.isActive),
        isClaimed: Boolean(uv),
        isUsed: Boolean(uv?.isUsed)
      };
    });
    res.json(result);
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
};

// GET /api/promotions/my-vouchers (Single Source of Truth từ UserVoucher + Promotion)
exports.getMyVouchers = async (req, res) => {
  try {
    const userId = req.user.id;
    const now = new Date();
    const userVouchers = await UserVoucher.find({ userId }).sort({ savedAt: -1 }).lean();
    const promoIds = userVouchers.map((uv) => Number(uv.promotionId));
    const promos = promoIds.length ? await Promotion.find({ id: { $in: promoIds } }).lean() : [];
    const promoMap = new Map(promos.map((p) => [Number(p.id), p]));

    const result = userVouchers
      .filter((uv) => promoMap.has(Number(uv.promotionId)))
      .map((uv) => {
        const promo = promoMap.get(Number(uv.promotionId));
        const isExpired = Boolean(promo.endDate && now > new Date(promo.endDate));
        const isDisabled = promo.isActive === false;
        const isOutOfStock = Boolean(promo.usageLimit && (promo.usedCount || 0) >= promo.usageLimit);
        return {
          id: uv.id,
          promotionId: promo.id,
          isUsed: Boolean(uv.isUsed),
          usedAt: uv.usedAt,
          savedAt: uv.savedAt,
          isExpired,
          isDisabled,
          isOutOfStock,
          canUse: !uv.isUsed && !isExpired && !isDisabled && !isOutOfStock,
          promotion: promo
        };
      });

    res.json(result);
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
};

// POST /api/promotions/save/:id — Lưu mã ưu đãi (chống trùng nguyên tử + đồng bộ realtime)
exports.saveVoucher = async (req, res) => {
  try {
    const userId = req.user.id;
    const promotionId = Number(req.params.id);
    if (!Number.isFinite(promotionId) || promotionId <= 0) {
      return res.status(400).json({ message: 'Mã khuyến mãi không hợp lệ' });
    }

    const promo = await Promotion.findOne({ id: promotionId });
    if (!promo) return res.status(404).json({ message: 'Khuyến mãi không tồn tại' });
    if (!promo.isActive || promo.isVisible === false) {
      return res.status(400).json({ message: 'Mã ưu đãi này đã bị vô hiệu hóa hoặc không khả dụng' });
    }

    const now = new Date();
    if (promo.endDate && now > new Date(promo.endDate)) {
      return res.status(400).json({ message: 'Mã ưu đãi này đã hết hạn' });
    }
    if (promo.usageLimit && (promo.usedCount || 0) >= promo.usageLimit) {
      return res.status(400).json({ message: 'Mã ưu đãi đã hết lượt sử dụng' });
    }

    const existing = await UserVoucher.findOne({ userId, promotionId });
    if (existing) {
      return res.status(400).json({ message: 'Bạn đã lưu mã này rồi', isSaved: true });
    }

    const maxUv = await UserVoucher.findOne().sort({ id: -1 }).lean();
    const newId = maxUv ? Number(maxUv.id) + 1 : 1;

    try {
      await UserVoucher.create({
        id: newId,
        userId,
        promotionId,
        savedAt: new Date(),
        isUsed: false
      });
    } catch (dupErr) {
      if (dupErr && dupErr.code === 11000) {
        return res.status(400).json({ message: 'Bạn đã lưu mã này rồi', isSaved: true });
      }
      throw dupErr;
    }

    // Phát sự kiện đồng bộ giữa Thông báo & Ưu đãi của tôi (trên mọi tab/thiết bị đang mở của user)
    emitToUser(userId, 'voucher:sync', { promotionId, isSaved: true });

    // Nếu mã này sắp hết hạn trong vòng 24h -> kiểm tra gửi nhắc ngay
    if (promo.endDate) {
      const diffMs = new Date(promo.endDate).getTime() - now.getTime();
      if (diffMs > 0 && diffMs <= 24 * 60 * 60 * 1000) {
        await checkExpiringSavedVouchers().catch(() => {});
      }
    }

    res.json({ message: 'Lưu mã khuyến mãi thành công', promotionId, isSaved: true });
  } catch (err) {
    res.status(500).json({ message: 'Lỗi hệ thống khi lưu mã: ' + err.message });
  }
};

// DELETE /api/promotions/save/:id — Bỏ lưu mã ưu đãi (không xóa lịch sử thông báo, đồng bộ nguồn dữ liệu thống nhất)
exports.unsaveVoucher = async (req, res) => {
  try {
    const userId = req.user.id;
    const promotionId = Number(req.params.id);
    if (!Number.isFinite(promotionId) || promotionId <= 0) {
      return res.status(400).json({ message: 'Mã khuyến mãi không hợp lệ' });
    }

    const existing = await UserVoucher.findOne({ userId, promotionId });
    if (!existing) {
      return res.status(404).json({ message: 'Mã này chưa nằm trong danh sách ưu đãi đã lưu của bạn', isSaved: false });
    }
    if (existing.isUsed) {
      return res.status(400).json({ message: 'Không thể bỏ lưu mã ưu đãi đã được sử dụng' });
    }

    await UserVoucher.deleteOne({ _id: existing._id });
    emitToUser(userId, 'voucher:sync', { promotionId, isSaved: false });

    res.json({ message: 'Đã bỏ lưu mã ưu đãi', promotionId, isSaved: false });
  } catch (err) {
    res.status(500).json({ message: 'Lỗi hệ thống khi bỏ lưu mã: ' + err.message });
  }
};

// GET /api/promotions/validate/:code
exports.validatePromotion = async (req, res) => {
  try {
    const code = (req.params.code || '').trim();
    const orderAmount = Number(req.query.orderAmount || 0);
    const userId = req.user ? req.user.id : null;

    const promo = await Promotion.findOne({
      code: { $regex: `^${code.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`, $options: 'i' }
    });

    if (!promo) return res.status(400).json({ valid: false, message: 'Mã giảm giá không tồn tại' });
    if (!promo.isActive) return res.status(400).json({ valid: false, message: 'Mã giảm giá này đã bị vô hiệu hóa' });

    const now = new Date();
    if (promo.startDate && now < new Date(promo.startDate)) {
      return res.status(400).json({ valid: false, message: 'Mã giảm giá chưa đến thời gian áp dụng' });
    }
    if (promo.endDate && now > new Date(promo.endDate)) {
      return res.status(400).json({ valid: false, message: 'Mã giảm giá đã hết thời gian áp dụng' });
    }
    if (promo.usageLimit && (promo.usedCount || 0) >= promo.usageLimit) {
      return res.status(400).json({ valid: false, message: 'Mã giảm giá đã hết lượt sử dụng' });
    }

    if (userId) {
      const uv = await UserVoucher.findOne({ userId, promotionId: promo.id });
      if (uv && uv.isUsed) {
        return res.status(400).json({ valid: false, message: 'Bạn đã sử dụng mã này cho đơn hàng khác rồi' });
      }
    }

    if (promo.minOrderAmount && orderAmount < promo.minOrderAmount) {
      return res.status(400).json({
        valid: false,
        message: `Đơn hàng tối thiểu ${Number(promo.minOrderAmount).toLocaleString('vi-VN')}₫ để áp dụng mã này`
      });
    }

    let discountAmount = orderAmount * (promo.discount / 100);
    if (promo.maxDiscountAmount && discountAmount > promo.maxDiscountAmount) {
      discountAmount = promo.maxDiscountAmount;
    }

    res.json({
      valid: true,
      discountPercent: promo.discount,
      discountAmount: Math.floor(discountAmount),
      message: 'Áp dụng mã giảm giá thành công'
    });
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
};

// POST /api/promotions/use-voucher (Yêu cầu xác thực & kiểm tra trạng thái hợp lệ)
exports.useVoucher = async (req, res) => {
  try {
    const code = req.body && req.body.code;
    if (!code) return res.status(400).json({ message: 'Thiếu mã voucher' });

    const promo = await Promotion.findOne({
      code: { $regex: `^${String(code).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`, $options: 'i' }
    });
    if (!promo) return res.status(404).json({ message: 'Mã giảm giá không tồn tại' });
    if (!promo.isActive) return res.status(400).json({ message: 'Mã giảm giá đã bị vô hiệu hóa' });
    if (promo.endDate && new Date() > new Date(promo.endDate)) {
      return res.status(400).json({ message: 'Mã giảm giá đã hết hạn' });
    }
    if (promo.usageLimit && (promo.usedCount || 0) >= promo.usageLimit) {
      return res.status(400).json({ message: 'Mã giảm giá đã hết lượt sử dụng' });
    }

    if (req.user) {
      const uv = await UserVoucher.findOne({ userId: req.user.id, promotionId: promo.id });
      if (uv) {
        if (uv.isUsed) {
          return res.status(400).json({ message: 'Bạn đã sử dụng mã này rồi' });
        }
        uv.isUsed = true;
        uv.usedAt = new Date();
        await uv.save();
        emitToUser(req.user.id, 'voucher:sync', { promotionId: promo.id, isUsed: true });
      }
    }

    promo.usedCount = (promo.usedCount || 0) + 1;
    await promo.save();
    res.json({ message: 'Đã đánh dấu sử dụng voucher' });
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
};

// POST /api/promotions (Admin — tự động tạo thông báo ưu đãi mới cho khách hàng đủ điều kiện)
exports.createPromotion = async (req, res) => {
  try {
    const maxP = await Promotion.findOne().sort({ id: -1 }).lean();
    const nextId = maxP ? Number(maxP.id) + 1 : 1;

    const cleanFields = pickPromotionFields(req.body);
    const cleanName = removeDiacritics(cleanFields.name || '').replace(/\s+/g, '').toUpperCase().slice(0, 20);
    const codeToUse = cleanFields.code ? String(cleanFields.code).trim().toUpperCase() : `MA${nextId}${cleanName}`;

    const promo = await Promotion.create({
      ...cleanFields,
      id: nextId,
      code: codeToUse,
      isActive: cleanFields.isActive !== undefined ? Boolean(cleanFields.isActive) : true,
      isVisible: cleanFields.isVisible !== undefined ? Boolean(cleanFields.isVisible) : true,
      createdAt: new Date()
    });

    await notifyNewPromotion(promo).catch((e) => console.error('[CreatePromo Notify Error]:', e.message));
    const io = getIO();
    if (io) io.emit('voucher:sync', { promotionId: promo.id, action: 'created' });

    res.status(201).json(promo);
  } catch (err) {
    res.status(400).json({ message: err.message });
  }
};

// PUT /api/promotions/:id (Admin — đồng bộ trạng thái & kiểm tra lại lịch nhắc hết hạn nếu đổi endDate)
exports.updatePromotion = async (req, res) => {
  try {
    const id = Number(req.params.id);
    const prev = await Promotion.findOne({ id }).lean();
    if (!prev) return res.status(404).json({ message: 'Không tìm thấy khuyến mãi' });

    const update = pickPromotionFields(req.body);
    if (update.code) update.code = String(update.code).trim().toUpperCase();

    const promo = await Promotion.findOneAndUpdate({ id }, update, { new: true });

    // Nếu mã vừa chuyển từ tắt/ẩn sang bật/công khai -> gửi thông báo ưu đãi mới (eventKey chống trùng)
    const wasPublic = Boolean(prev.isActive && prev.isVisible !== false);
    const nowPublic = Boolean(promo.isActive && promo.isVisible !== false);
    if (!wasPublic && nowPublic) {
      await notifyNewPromotion(promo).catch(() => {});
    }

    // Nếu thay đổi thời hạn -> kiểm tra lại lịch nhắc 24h cho người đã lưu
    if (update.endDate !== undefined && promo.isActive) {
      await checkExpiringSavedVouchers().catch(() => {});
    }

    const io = getIO();
    if (io) io.emit('voucher:sync', { promotionId: promo.id, action: 'updated', isActive: promo.isActive });

    res.json(promo);
  } catch (err) {
    res.status(400).json({ message: err.message });
  }
};

// DELETE /api/promotions/:id (Admin)
exports.deletePromotion = async (req, res) => {
  try {
    const id = Number(req.params.id);
    const promo = await Promotion.findOneAndDelete({ id });
    if (!promo) return res.status(404).json({ message: 'Không tìm thấy khuyến mãi' });

    const io = getIO();
    if (io) io.emit('voucher:sync', { promotionId: id, action: 'deleted' });

    res.status(204).send();
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
};
