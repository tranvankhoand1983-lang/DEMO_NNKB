const Promotion = require('../models/Promotion');
const UserVoucher = require('../models/UserVoucher');

const removeDiacritics = (text = '') =>
  text.normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/đ/g, 'd').replace(/Đ/g, 'D');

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
    const promos = allPromos.filter(p => {
      if (p.startDate && now < new Date(p.startDate)) return false;
      if (p.endDate && now > new Date(p.endDate)) return false;
      if (p.usageLimit && (p.usedCount || 0) >= p.usageLimit) return false;
      return true;
    });

    let claimedIds = [];
    if (userId) {
      const uvs = await UserVoucher.find({ userId });
      claimedIds = uvs.map(uv => Number(uv.promotionId));
    }

    const result = promos.map(p => ({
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
      isClaimed: claimedIds.includes(Number(p.id))
    }));
    res.json(result);
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
};

// GET /api/promotions/my-vouchers (Khớp 100% C#: [{ id, isUsed, usedAt, savedAt, promotion }])
exports.getMyVouchers = async (req, res) => {
  try {
    const userId = req.user.id;
    const userVouchers = await UserVoucher.find({ userId }).sort({ savedAt: -1 });
    const promoIds = userVouchers.map(uv => Number(uv.promotionId));
    const promos = promoIds.length ? await Promotion.find({ id: { $in: promoIds } }) : [];
    const promoMap = new Map(promos.map(p => [Number(p.id), p]));

    const result = userVouchers
      .filter(uv => promoMap.has(Number(uv.promotionId)))
      .map(uv => ({
        id: uv.id,
        isUsed: Boolean(uv.isUsed),
        usedAt: uv.usedAt,
        savedAt: uv.savedAt,
        promotion: promoMap.get(Number(uv.promotionId))
      }));

    res.json(result);
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
};

// POST /api/promotions/save/:id
exports.saveVoucher = async (req, res) => {
  try {
    const userId = req.user.id;
    const promotionId = Number(req.params.id);

    const promo = await Promotion.findOne({ id: promotionId });
    if (!promo) return res.status(404).json({ message: 'Khuyến mãi không tồn tại' });

    const existing = await UserVoucher.findOne({ userId, promotionId });
    if (existing) return res.status(400).json({ message: 'Bạn đã lưu mã này rồi' });

    const maxUv = await UserVoucher.findOne().sort({ id: -1 });
    const newId = maxUv ? maxUv.id + 1 : 1;

    await UserVoucher.create({
      id: newId,
      userId,
      promotionId,
      savedAt: new Date(),
      isUsed: false
    });

    res.json({ message: 'Lưu mã khuyến mãi thành công' });
  } catch (err) {
    res.status(500).json({ message: 'Lỗi hệ thống khi lưu mã: ' + err.message });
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

// POST /api/promotions/use-voucher
exports.useVoucher = async (req, res) => {
  try {
    const code = req.body && req.body.code;
    if (!code) return res.status(400).json({ message: 'Thiếu mã voucher' });

    const promo = await Promotion.findOne({
      code: { $regex: `^${String(code).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`, $options: 'i' }
    });
    if (!promo) return res.status(404).json({ message: 'Mã giảm giá không tồn tại' });

    if (req.user) {
      const uv = await UserVoucher.findOne({ userId: req.user.id, promotionId: promo.id });
      if (uv) {
        uv.isUsed = true;
        uv.usedAt = new Date();
        await uv.save();
      }
    }

    promo.usedCount = (promo.usedCount || 0) + 1;
    await promo.save();
    res.json({ message: 'Đã đánh dấu sử dụng voucher' });
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
};

// POST /api/promotions (Admin)
exports.createPromotion = async (req, res) => {
  try {
    const maxP = await Promotion.findOne().sort({ id: -1 });
    const nextId = maxP ? maxP.id + 1 : 1;

    const cleanName = removeDiacritics(req.body.name || '').replace(/\s+/g, '').toUpperCase().slice(0, 20);
    const codeToUse = req.body.code ? String(req.body.code).trim().toUpperCase() : `MA${nextId}${cleanName}`;

    const promo = await Promotion.create({
      ...req.body,
      id: nextId,
      code: codeToUse,
      isActive: req.body.isActive !== undefined ? Boolean(req.body.isActive) : true,
      createdAt: new Date()
    });
    res.status(201).json(promo);
  } catch (err) {
    res.status(400).json({ message: err.message });
  }
};

// PUT /api/promotions/:id (Admin)
exports.updatePromotion = async (req, res) => {
  try {
    const update = { ...req.body };
    if (update.code) update.code = String(update.code).toUpperCase();
    const promo = await Promotion.findOneAndUpdate({ id: Number(req.params.id) }, update, { new: true });
    if (!promo) return res.status(404).json({ message: 'Không tìm thấy khuyến mãi' });
    res.json(promo);
  } catch (err) {
    res.status(400).json({ message: err.message });
  }
};

// DELETE /api/promotions/:id (Admin)
exports.deletePromotion = async (req, res) => {
  try {
    const promo = await Promotion.findOneAndDelete({ id: Number(req.params.id) });
    if (!promo) return res.status(404).json({ message: 'Không tìm thấy khuyến mãi' });
    res.status(204).send();
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
};
