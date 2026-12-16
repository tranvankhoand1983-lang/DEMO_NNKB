const mongoose = require('mongoose');

const productSnapshotSchema = new mongoose.Schema({
  id: { type: Number },
  sku: { type: String, default: '' },
  name: { type: String, default: '' },
  price: { type: Number, default: 0 },
  originalPrice: { type: Number, default: null },
  image: { type: String, default: '' },
  category: { type: String, default: '' },
  variantSize: { type: String, default: '' },
  url: { type: String, default: '' }
}, { _id: false });

const orderItemSnapshotSchema = new mongoose.Schema({
  productId: { type: Number },
  name: { type: String, default: '' },
  image: { type: String, default: '' },
  size: { type: String, default: '' },
  quantity: { type: Number, default: 1 },
  unitPrice: { type: Number, default: 0 },
  lineTotal: { type: Number, default: 0 }
}, { _id: false });

const orderSnapshotSchema = new mongoose.Schema({
  orderId: { type: String, default: '' },
  transactionId: { type: String, default: null },
  orderDate: { type: Date, default: null },
  paidAt: { type: Date, default: null },
  items: { type: [orderItemSnapshotSchema], default: [] },
  subtotal: { type: Number, default: 0 },
  shippingFee: { type: Number, default: 0 },
  discountAmount: { type: Number, default: 0 },
  totalAmount: { type: Number, default: 0 },
  paymentMethod: { type: String, default: '' },
  paymentStatus: { type: String, default: '' },
  orderStatus: { type: String, default: '' },
  recipientName: { type: String, default: '' },
  phone: { type: String, default: '' },
  address: { type: String, default: '' },
  eventType: { type: String, default: '' },
  eventTitle: { type: String, default: '' },
  cancelReason: { type: String, default: '' },
  cancelledBy: { type: String, default: null },
  cancelledAt: { type: Date, default: null },
  refundAmount: { type: Number, default: 0 },
  refundedAt: { type: Date, default: null }
}, { _id: false });

const messageSchema = new mongoose.Schema({
  id: { type: String, required: true, unique: true },
  conversationId: { type: String, required: true, index: true },
  senderId: { type: String, required: true },
  senderName: { type: String, required: true },
  senderRole: { type: String, enum: ['customer', 'admin', 'staff', 'system'], required: true },
  recipientId: { type: String, default: null, index: true },
  type: { type: String, enum: ['text', 'product', 'order'], default: 'text' },
  content: { type: String, default: '', maxlength: 4000 },
  productId: { type: Number, default: null },
  productSnapshot: { type: productSnapshotSchema, default: null },
  orderId: { type: String, default: null, index: true },
  orderSnapshot: { type: orderSnapshotSchema, default: null },
  eventKey: { type: String, default: undefined },
  isRead: { type: Boolean, default: false },
  readAt: { type: Date, default: null },
  createdAt: { type: Date, default: Date.now, index: true }
});

messageSchema.index({ conversationId: 1, createdAt: -1 });
messageSchema.index({ eventKey: 1 }, { unique: true, sparse: true });

module.exports = mongoose.model('Message', messageSchema, 'messages');
