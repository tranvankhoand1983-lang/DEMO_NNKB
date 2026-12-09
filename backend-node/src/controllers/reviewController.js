const Review = require('../models/Review');
const User = require('../models/User');

// GET /api/reviews/product/:id — Khớp C#: { id, userId, userName, rating, comment, createdAt }
exports.getReviewsByProduct = async (req, res) => {
  try {
    const reviews = await Review.find({ product_id: Number(req.params.id) }).sort({ created_at: -1 });
    const userIds = [...new Set(reviews.map(r => r.user_id).filter(Boolean))];
    const users = userIds.length ? await User.find({ id: { $in: userIds } }, { id: 1, fullName: 1, name: 1 }) : [];
    const userMap = new Map(users.map(u => [u.id, u.fullName || u.name || 'Anonymous']));

    res.json(reviews.map(r => ({
      id: r.id,
      userId: r.user_id,
      userName: userMap.get(r.user_id) || 'Anonymous',
      rating: r.rating,
      comment: r.comment,
      createdAt: r.created_at
    })));
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
};

// POST /api/reviews
exports.createReview = async (req, res) => {
  try {
    const maxR = await Review.findOne().sort({ id: -1 });
    const newId = maxR ? maxR.id + 1 : 1;
    const review = await Review.create({
      id: newId,
      user_id: req.user.id,
      product_id: Number(req.body.productId || req.body.product_id),
      rating: Number(req.body.rating),
      comment: req.body.comment || '',
      created_at: new Date()
    });
    res.status(200).json({
      id: review.id,
      userId: review.user_id,
      userName: req.user.fullName || req.user.name || 'Khách hàng',
      rating: review.rating,
      comment: review.comment,
      createdAt: review.created_at
    });
  } catch (err) {
    res.status(400).json({ message: err.message });
  }
};

// DELETE /api/reviews/:id (Admin)
exports.deleteReview = async (req, res) => {
  try {
    const r = await Review.findOneAndDelete({ id: Number(req.params.id) });
    if (!r) return res.status(404).json({ message: 'Không tìm thấy đánh giá' });
    res.status(204).send();
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
};
