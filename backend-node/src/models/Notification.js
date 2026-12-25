const mongoose = require('mongoose');

const notificationSchema = new mongoose.Schema({
  id: { type: String, required: true, unique: true },
  recipientId: { type: String, required: true, index: true },
  recipientRole: { type: String, enum: ['customer', 'admin'], required: true },
  type: {
    type: String,
    enum: [
      'chat_message',
      'order_created',
      'payment_paid',
      'payment_failed',
      'order_status',
      'order_cancelled',
      'order_refunded',
      'review',
      'promotion_new',
      'promotion_expiring',
      'product_new',
      'contact_message',
      'contract_event'
    ],
    required: true
  },
  title: { type: String, required: true },
  message: { type: String, required: true },
  link: { type: String, required: true },
  conversationId: { type: String, default: null },
  orderId: { type: String, default: null },
  promotionId: { type: Number, default: null, index: true },
  productId: { type: Number, default: null, index: true },
  imageUrl: { type: String, default: null },
  eventKey: { type: String, default: undefined },
  isRead: { type: Boolean, default: false, index: true },
  readAt: { type: Date, default: null },
  createdAt: { type: Date, default: Date.now, index: true }
});

notificationSchema.index({ recipientId: 1, createdAt: -1 });
notificationSchema.index({ recipientId: 1, isRead: 1 });
notificationSchema.index({ eventKey: 1 }, { unique: true, sparse: true });

module.exports = mongoose.model('Notification', notificationSchema, 'notifications');
