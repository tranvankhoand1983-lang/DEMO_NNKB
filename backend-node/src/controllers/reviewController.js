const Review = require('../models/Review');
const User = require('../models/User');
const Product = require('../models/Product');
const Order = require('../models/Order');

const COMPLETED_ORDER_STATUSES = ['Hoàn tất', 'Completed', 'completed'];
const MAX_COMMENT_LENGTH = 1000;
const MIN_COMMENT_LENGTH = 5;
const MAX_IMAGES = 5;

const isValidMediaUrl = (val) => {
  if (typeof val !== 'string' || !val.trim()) return false;
  const s = val.trim();
  if (/^https?:\/\/\S+$/i.test(s)) return s.length <= 1500;
  if (/^data:image\/(?:jpeg|jpg|png|webp|gif);base64,[A-Za-z0-9+/=]+$/i.test(s)) {
    return s.length <= 2 * 1024 * 1024; // <= 2MB base64 per image
  }
  return false;
};

// Tính thống kê thực tế cho ĐÚNG 1 sản phẩm từ collection reviews
const computeProductReviewStats = async (productId) => {
  const pid = Number(productId);
  const allForProduct = await Review.find({ product_id: pid }, { rating: 1 }).lean();
  const counts = { 5: 0, 4: 0, 3: 0, 2: 0, 1: 0 };
  let sum = 0;
  for (const r of allForProduct) {
    const star = Math.min(5, Math.max(1, Math.round(Number(r.rating) || 0)));
    if (counts[star] !== undefined) {
      counts[star] += 1;
      sum += star;
    }
  }
  const totalReviews = allForProduct.length;
  const averageRating = totalReviews > 0 ? Math.round((sum / totalReviews) * 10) / 10 : 0;
  return { averageRating, totalReviews, counts };
};

// Đồng bộ Product.rating, Product.reviews, Product.reviewCount từ dữ liệu thật trong DB
const syncProductRatingStats = async (productId) => {
  const pid = Number(productId);
  const stats = await computeProductReviewStats(pid);
  await Product.findOneAndUpdate(
    { id: pid },
    {
      $set: {
        rating: stats.averageRating,
        reviews: stats.totalReviews,
        reviewCount: stats.totalReviews
      }
    }
  );
  return stats;
};

// Tìm các đơn hàng Hoàn tất hợp lệ để đánh giá sản phẩm cho user hiện tại
const getUserReviewEligibility = async (userId, productId) => {
  const pid = Number(productId);
  const completedOrders = await Order.find({
    userId,
    $or: [
      { orderStatus: { $in: COMPLETED_ORDER_STATUSES } },
      { status: { $in: COMPLETED_ORDER_STATUSES } }
    ],
    'items.productId': pid
  }).sort({ createdAt: -1 }).lean();

  const existingReviews = await Review.find({
    user_id: userId,
    product_id: pid
  }).lean();

  const reviewedOrderIds = new Set(existingReviews.map((r) => r.orderId).filter(Boolean));
  const hasLegacyReviewWithoutOrder = existingReviews.some((r) => !r.orderId);

  const eligibleOrders = [];
  for (const ord of completedOrders) {
    if (reviewedOrderIds.has(ord.id)) continue;
    const matchedItem = (ord.items || []).find((it) => Number(it.productId) === pid);
    eligibleOrders.push({
      orderId: ord.id,
      size: matchedItem?.size || '',
      purchasedAt: ord.createdAt
    });
  }

  // Nếu có review cũ không gắn orderId và số review >= số đơn hoàn tất -> không cho gửi thêm
  const remainingSlots = hasLegacyReviewWithoutOrder
    ? Math.max(0, completedOrders.length - existingReviews.length)
    : eligibleOrders.length;

  const canReview = remainingSlots > 0 && eligibleOrders.length > 0;
  let reason = '';
  if (!canReview) {
    if (completedOrders.length === 0) {
      reason = 'Bạn chỉ có thể đánh giá sau khi đã mua sản phẩm này và đơn hàng đã giao thành công (Hoàn tất).';
    } else {
      reason = 'Bạn đã hoàn tất đánh giá cho tất cả các lượt mua sản phẩm này.';
    }
  }

  return {
    canReview,
    completedOrderCount: completedOrders.length,
    eligibleOrders: canReview ? eligibleOrders : [],
    alreadyReviewedOrderIds: Array.from(reviewedOrderIds),
    reason
  };
};

// GET /api/reviews/product/:id?rating=&sort=&page=&limit=
exports.getReviewsByProduct = async (req, res) => {
  try {
    const productId = Number(req.params.id);
    if (!Number.isFinite(productId) || productId <= 0) {
      return res.status(400).json({ message: 'Mã sản phẩm không hợp lệ.' });
    }

    const filter = { product_id: productId };
    const ratingParam = req.query.rating ? Number(req.query.rating) : null;
    if (ratingParam && Number.isInteger(ratingParam) && ratingParam >= 1 && ratingParam <= 5) {
      filter.rating = ratingParam;
    }

    const sortDir = req.query.sort === 'oldest' ? 1 : -1;
    const page = Math.max(1, Number(req.query.page) || 1);
    const limit = Math.min(50, Math.max(1, Number(req.query.limit) || 10));
    const skip = (page - 1) * limit;

    const [totalFiltered, reviews, stats] = await Promise.all([
      Review.countDocuments(filter),
      Review.find(filter).sort({ created_at: sortDir, id: sortDir }).skip(skip).limit(limit).lean(),
      computeProductReviewStats(productId)
    ]);

    const userIds = [...new Set(reviews.map((r) => r.user_id).filter(Boolean))];
    const users = userIds.length
      ? await User.find({ id: { $in: userIds } }, { id: 1, fullName: 1, name: 1, avatar: 1 }).lean()
      : [];
    const userMap = new Map(users.map((u) => [u.id, u]));

    const mapped = reviews.map((r) => {
      const u = userMap.get(r.user_id);
      return {
        id: r.id,
        productId: r.product_id,
        userId: r.user_id,
        userName: u?.fullName || u?.name || 'Khách hàng',
        userAvatar: u?.avatar || null,
        orderId: r.orderId || null,
        variantSize: r.variantSize || null,
        rating: r.rating,
        comment: r.comment,
        images: Array.isArray(r.images) ? r.images : [],
        isVerifiedPurchase: Boolean(r.isVerifiedPurchase || r.orderId),
        createdAt: r.created_at,
        updatedAt: r.updated_at || r.created_at
      };
    });

    res.json({
      productId,
      reviews: mapped,
      stats,
      pagination: {
        page,
        limit,
        total: totalFiltered,
        totalPages: Math.max(1, Math.ceil(totalFiltered / limit))
      }
    });
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
};

// GET /api/reviews/eligibility/:productId (Customer logged in)
exports.checkReviewEligibility = async (req, res) => {
  try {
    const productId = Number(req.params.productId);
    if (!Number.isFinite(productId) || productId <= 0) {
      return res.status(400).json({ message: 'Mã sản phẩm không hợp lệ.' });
    }
    const result = await getUserReviewEligibility(req.user.id, productId);
    res.json(result);
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
};

// POST /api/reviews
exports.createReview = async (req, res) => {
  try {
    const productId = Number(req.body.productId || req.body.product_id);
    const rating = Number(req.body.rating);
    const comment = typeof req.body.comment === 'string' ? req.body.comment.trim() : '';
    const requestedOrderId = typeof req.body.orderId === 'string' ? req.body.orderId.trim() : null;
    const rawImages = Array.isArray(req.body.images) ? req.body.images : [];

    if (!Number.isFinite(productId) || productId <= 0) {
      return res.status(400).json({ message: 'Sản phẩm không hợp lệ.' });
    }
    const product = await Product.findOne({ id: productId }).lean();
    if (!product) {
      return res.status(404).json({ message: 'Sản phẩm không tồn tại.' });
    }

    if (!Number.isInteger(rating) || rating < 1 || rating > 5) {
      return res.status(400).json({ message: 'Số sao đánh giá phải từ 1 đến 5 sao.' });
    }
    if (!comment) {
      return res.status(400).json({ message: 'Vui lòng nhập nội dung nhận xét về sản phẩm.' });
    }
    if (comment.length < MIN_COMMENT_LENGTH) {
      return res.status(400).json({ message: `Nội dung đánh giá cần tối thiểu ${MIN_COMMENT_LENGTH} ký tự.` });
    }
    if (comment.length > MAX_COMMENT_LENGTH) {
      return res.status(400).json({ message: `Nội dung đánh giá không được vượt quá ${MAX_COMMENT_LENGTH} ký tự.` });
    }
    if (rawImages.length > MAX_IMAGES) {
      return res.status(400).json({ message: `Chỉ được đính kèm tối đa ${MAX_IMAGES} hình ảnh.` });
    }
    const validImages = [];
    for (const img of rawImages) {
      if (!isValidMediaUrl(img)) {
        return res.status(400).json({ message: 'Định dạng hình ảnh đính kèm không hợp lệ hoặc vượt quá 2MB.' });
      }
      validImages.push(img.trim());
    }

    // Kiểm tra quyền đánh giá xác minh mua hàng tại Backend
    const eligibility = await getUserReviewEligibility(req.user.id, productId);
    if (!eligibility.canReview) {
      return res.status(403).json({ message: eligibility.reason });
    }

    let chosenOrder = eligibility.eligibleOrders[0];
    if (requestedOrderId) {
      const matched = eligibility.eligibleOrders.find((o) => o.orderId === requestedOrderId);
      if (!matched) {
        return res.status(403).json({
          message: 'Đơn hàng được chọn không hợp lệ, không chứa sản phẩm này, chưa hoàn tất hoặc đã được đánh giá.'
        });
      }
      chosenOrder = matched;
    }

    // Chống tạo trùng đánh giá cùng (user_id, product_id, orderId)
    const duplicate = await Review.findOne({
      user_id: req.user.id,
      product_id: productId,
      orderId: chosenOrder.orderId
    }).lean();
    if (duplicate) {
      return res.status(409).json({ message: 'Bạn đã đánh giá sản phẩm này cho đơn hàng này rồi.' });
    }

    const maxR = await Review.findOne().sort({ id: -1 }).lean();
    const newId = maxR ? Number(maxR.id) + 1 : 1;
    const now = new Date();

    const review = await Review.create({
      id: newId,
      user_id: req.user.id,
      product_id: productId,
      orderId: chosenOrder.orderId,
      variantSize: chosenOrder.size || null,
      rating,
      comment,
      images: validImages,
      isVerifiedPurchase: true,
      created_at: now,
      updated_at: now
    });

    const stats = await syncProductRatingStats(productId);

    res.status(201).json({
      review: {
        id: review.id,
        productId: review.product_id,
        userId: review.user_id,
        userName: req.user.fullName || req.user.name || 'Khách hàng',
        userAvatar: req.user.avatar || null,
        orderId: review.orderId,
        variantSize: review.variantSize,
        rating: review.rating,
        comment: review.comment,
        images: review.images,
        isVerifiedPurchase: review.isVerifiedPurchase,
        createdAt: review.created_at,
        updatedAt: review.updated_at
      },
      stats
    });
  } catch (err) {
    res.status(400).json({ message: err.message });
  }
};

// PUT /api/reviews/:id (Chỉ chính chủ đánh giá được sửa)
exports.updateReview = async (req, res) => {
  try {
    const review = await Review.findOne({ id: Number(req.params.id) });
    if (!review) return res.status(404).json({ message: 'Không tìm thấy đánh giá.' });

    if (review.user_id !== req.user.id) {
      return res.status(403).json({ message: 'Bạn không có quyền chỉnh sửa đánh giá của người khác.' });
    }

    const rating = req.body.rating !== undefined ? Number(req.body.rating) : review.rating;
    const comment = req.body.comment !== undefined ? String(req.body.comment).trim() : review.comment;
    if (!Number.isInteger(rating) || rating < 1 || rating > 5) {
      return res.status(400).json({ message: 'Số sao đánh giá phải từ 1 đến 5 sao.' });
    }
    if (!comment || comment.length < MIN_COMMENT_LENGTH || comment.length > MAX_COMMENT_LENGTH) {
      return res.status(400).json({
        message: `Nội dung đánh giá phải từ ${MIN_COMMENT_LENGTH} đến ${MAX_COMMENT_LENGTH} ký tự.`
      });
    }

    if (Array.isArray(req.body.images)) {
      if (req.body.images.length > MAX_IMAGES) {
        return res.status(400).json({ message: `Chỉ được đính kèm tối đa ${MAX_IMAGES} hình ảnh.` });
      }
      for (const img of req.body.images) {
        if (!isValidMediaUrl(img)) {
          return res.status(400).json({ message: 'Hình ảnh đính kèm không hợp lệ.' });
        }
      }
      review.images = req.body.images.map((i) => i.trim());
    }

    review.rating = rating;
    review.comment = comment;
    review.updated_at = new Date();
    await review.save();

    const stats = await syncProductRatingStats(review.product_id);

    res.json({
      review: {
        id: review.id,
        productId: review.product_id,
        userId: review.user_id,
        userName: req.user.fullName || req.user.name || 'Khách hàng',
        userAvatar: req.user.avatar || null,
        orderId: review.orderId,
        variantSize: review.variantSize,
        rating: review.rating,
        comment: review.comment,
        images: review.images,
        isVerifiedPurchase: Boolean(review.isVerifiedPurchase || review.orderId),
        createdAt: review.created_at,
        updatedAt: review.updated_at
      },
      stats
    });
  } catch (err) {
    res.status(400).json({ message: err.message });
  }
};

// DELETE /api/reviews/:id (Chính chủ hoặc Admin)
exports.deleteReview = async (req, res) => {
  try {
    const review = await Review.findOne({ id: Number(req.params.id) });
    if (!review) return res.status(404).json({ message: 'Không tìm thấy đánh giá.' });

    const isAdmin = String(req.user.role || '').toLowerCase() === 'admin';
    if (!isAdmin && review.user_id !== req.user.id) {
      return res.status(403).json({ message: 'Bạn không có quyền xóa đánh giá của người khác.' });
    }

    const productId = review.product_id;
    await Review.deleteOne({ id: review.id });
    const stats = await syncProductRatingStats(productId);

    res.json({ message: 'Đã xóa đánh giá thành công.', stats });
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
};

// GET /api/reviews/admin/all (Admin quản lý đánh giá)
exports.getAllReviewsAdmin = async (req, res) => {
  try {
    const productId = req.query.productId ? Number(req.query.productId) : null;
    const rating = req.query.rating ? Number(req.query.rating) : null;
    const filter = {};
    if (productId) filter.product_id = productId;
    if (rating && rating >= 1 && rating <= 5) filter.rating = rating;

    const reviews = await Review.find(filter).sort({ created_at: -1 }).limit(200).lean();
    const userIds = [...new Set(reviews.map((r) => r.user_id).filter(Boolean))];
    const prodIds = [...new Set(reviews.map((r) => r.product_id).filter(Boolean))];

    const [users, products] = await Promise.all([
      userIds.length ? User.find({ id: { $in: userIds } }, { id: 1, fullName: 1, name: 1, email: 1 }).lean() : [],
      prodIds.length ? Product.find({ id: { $in: prodIds } }, { id: 1, name: 1, sku: 1 }).lean() : []
    ]);
    const userMap = new Map(users.map((u) => [u.id, u]));
    const prodMap = new Map(products.map((p) => [p.id, p]));

    res.json(
      reviews.map((r) => ({
        id: r.id,
        productId: r.product_id,
        productName: prodMap.get(r.product_id)?.name || `Sản phẩm #${r.product_id}`,
        userId: r.user_id,
        userName: userMap.get(r.user_id)?.fullName || userMap.get(r.user_id)?.name || 'Khách hàng',
        userEmail: userMap.get(r.user_id)?.email || '',
        orderId: r.orderId || null,
        rating: r.rating,
        comment: r.comment,
        images: r.images || [],
        isVerifiedPurchase: Boolean(r.isVerifiedPurchase || r.orderId),
        createdAt: r.created_at
      }))
    );
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
};
