const mongoose = require('mongoose');

const reviewSchema = new mongoose.Schema({
  id: { type: Number, required: true, unique: true },
  user_id: { type: String, required: true, index: true },
  product_id: { type: Number, required: true, index: true },
  orderId: { type: String, default: null, index: true },
  variantSize: { type: String, default: null },
  rating: { type: Number, required: true, min: 1, max: 5 },
  comment: { type: String, required: true, trim: true, maxlength: 1000 },
  images: { type: [String], default: [] },
  isVerifiedPurchase: { type: Boolean, default: false },
  created_at: { type: Date, default: Date.now, index: true },
  updated_at: { type: Date, default: Date.now }
});

reviewSchema.index({ product_id: 1, created_at: -1 });
reviewSchema.index({ product_id: 1, rating: 1, created_at: -1 });
reviewSchema.index({ user_id: 1, product_id: 1, orderId: 1 });

module.exports = mongoose.model('Review', reviewSchema, 'reviews');
