const mongoose = require('mongoose');

const conversationSchema = new mongoose.Schema({
  id: { type: String, required: true, unique: true },
  customerId: { type: String, required: true, unique: true, index: true },
  customerName: { type: String, default: 'Khách hàng' },
  customerEmail: { type: String, default: '' },
  customerAvatar: { type: String, default: null },
  lastMessageText: { type: String, default: '' },
  lastMessageType: { type: String, enum: ['text', 'product', 'order'], default: 'text' },
  lastMessageSenderRole: { type: String, default: null },
  lastMessageAt: { type: Date, default: Date.now, index: true },
  unreadByCustomer: { type: Number, default: 0 },
  unreadByStore: { type: Number, default: 0 }
}, { timestamps: true });

conversationSchema.index({ lastMessageAt: -1 });

module.exports = mongoose.model('Conversation', conversationSchema, 'conversations');
