const mongoose = require('mongoose');

const contractItemSchema = new mongoose.Schema({
  productId: { type: Number, default: 0 },
  variantId: { type: Number, default: 0 },
  sku: { type: String, default: '' },
  name: { type: String, required: true },
  categoryName: { type: String, default: '' },
  materialName: { type: String, default: '' },
  size: { type: String, default: '' },
  quantity: { type: Number, required: true, min: 1 },
  unitPrice: { type: Number, required: true, min: 0 },
  lineTotal: { type: Number, required: true, min: 0 },
  warrantyMonths: { type: Number, default: 6 },
  warrantyTerms: { type: String, default: '' }
}, { _id: false });

const contractSignatureSchema = new mongoose.Schema({
  role: { type: String, enum: ['customer', 'admin'], required: true },
  actorId: { type: String, required: true },
  actorName: { type: String, required: true },
  actorEmail: { type: String, required: true },
  method: {
    type: String,
    enum: ['EMAIL_OTP', 'ADMIN_2FA_TOTP', 'ADMIN_REAUTH_PASSWORD'],
    required: true
  },
  versionNumber: { type: Number, required: true },
  contentHashAtSign: { type: String, required: true },
  consentAccepted: { type: Boolean, default: true },
  signedAt: { type: Date, required: true },
  ip: { type: String, default: '' },
  userAgent: { type: String, default: '' },
  // Dự phòng mở rộng GĐ 4 tích hợp CA công cộng (VNPT/Viettel/FPT)
  digitalSignatureMeta: { type: mongoose.Schema.Types.Mixed, default: null }
}, { _id: false });

const contractVersionSchema = new mongoose.Schema({
  version: { type: Number, required: true },
  templateId: { type: String, default: '' },
  templateVersion: { type: Number, default: 1 },
  snapshot: { type: mongoose.Schema.Types.Mixed, required: true },
  contentHashSha256: { type: String, required: true },
  integritySeal: { type: String, required: true },
  createdAt: { type: Date, default: Date.now },
  createdBy: { type: String, default: 'system' },
  note: { type: String, default: '' }
}, { _id: false });

const contractAddendumSchema = new mongoose.Schema({
  addendumCode: { type: String, required: true },
  type: { type: String, enum: ['AMENDMENT', 'CANCELLATION_LIQUIDATION'], default: 'AMENDMENT' },
  title: { type: String, required: true },
  reason: { type: String, required: true },
  details: { type: String, default: '' },
  refundAmount: { type: Number, default: 0 },
  createdBy: { type: String, required: true },
  createdByEmail: { type: String, default: '' },
  createdByRole: { type: String, default: 'admin' },
  createdAt: { type: Date, default: Date.now },
  parentHashSha256: { type: String, required: true },
  addendumHashSha256: { type: String, required: true },
  integritySeal: { type: String, required: true }
}, { _id: false });

const contractSchema = new mongoose.Schema({
  id: { type: String, required: true, unique: true },
  contractCode: { type: String, required: true, unique: true, index: true },
  contractType: { type: String, enum: ['SALES', 'CUSTOM_CRAFTING'], default: 'SALES' },
  // 1 đơn hàng thanh toán thành công chỉ có tối đa 1 hợp đồng mua bán (chống tạo trùng khi webhook lặp)
  orderId: { type: String, required: true, unique: true, index: true },
  customerId: { type: String, required: true, index: true },
  customerEmail: { type: String, required: true, index: true },
  customerName: { type: String, required: true },
  status: {
    type: String,
    enum: ['Draft', 'PendingCustomer', 'PendingAdmin', 'Signed', 'Rejected', 'Cancelled', 'Expired'],
    default: 'PendingCustomer',
    index: true
  },
  currentVersion: { type: Number, default: 1 },
  templateId: { type: String, default: '' },
  templateCode: { type: String, default: 'VELMORA_SALES_DEFAULT' },
  templateVersion: { type: Number, default: 1 },
  expiresAt: { type: Date, default: null, index: true },

  // Ảnh chụp dữ liệu bất biến của giao dịch & điều khoản tại thời điểm lập hợp đồng
  snapshot: {
    seller: {
      companyName: { type: String, default: '' },
      address: { type: String, default: '' },
      phone: { type: String, default: '' },
      email: { type: String, default: '' },
      representative: { type: String, default: '' },
      taxCode: { type: String, default: '' }
    },
    buyer: {
      userId: { type: String, default: '' },
      fullName: { type: String, default: '' },
      email: { type: String, default: '' },
      phone: { type: String, default: '' },
      address: { type: String, default: '' }
    },
    order: {
      orderId: { type: String, default: '' },
      orderDate: { type: String, default: '' },
      paymentMethod: { type: String, default: '' },
      paymentStatus: { type: String, default: 'Paid' },
      paymentOrderCode: { type: Number, default: null },
      paymentTransactionId: { type: String, default: null },
      paidAt: { type: String, default: '' },
      shippingMethod: { type: String, default: '' },
      shippingFee: { type: Number, default: 0 },
      discountCode: { type: String, default: null },
      discountAmount: { type: Number, default: 0 },
      subtotal: { type: Number, default: 0 },
      totalAmount: { type: Number, default: 0 }
    },
    items: { type: [contractItemSchema], default: [] },
    templateTitle: { type: String, default: '' },
    preamble: { type: String, default: '' },
    clauses: {
      type: [
        {
          code: String,
          title: String,
          body: String
        }
      ],
      default: []
    },
    warrantyPolicySummary: { type: String, default: '' }
  },

  versions: { type: [contractVersionSchema], default: [] },
  signatures: { type: [contractSignatureSchema], default: [] },

  // Dấu vân tay SHA-256 và niêm phong HMAC-SHA256 bằng khóa bí mật ngoài Database
  contentHashSha256: { type: String, required: true },
  integritySeal: { type: String, required: true },
  sealKeyVersion: { type: String, default: 'v1' },
  sealedAt: { type: Date, default: null },

  // Thử thách OTP xác nhận ký phía khách hàng (ẩn mặc định khỏi mọi truy vấn thông thường)
  signingOtp: {
    type: new mongoose.Schema({
      codeHash: { type: String, default: null },
      expiresAt: { type: Date, default: null },
      attempts: { type: Number, default: 0 },
      sentAt: { type: Date, default: null },
      windowStartAt: { type: Date, default: null },
      requestCountWindow: { type: Number, default: 0 },
      versionBound: { type: Number, default: 1 }
    }, { _id: false }),
    select: false,
    default: null
  },

  rejectedReason: { type: String, default: '' },
  rejectedAt: { type: Date, default: null },
  rejectedBy: { type: String, default: null },

  cancelledReason: { type: String, default: '' },
  cancelledAt: { type: Date, default: null },
  cancelledBy: { type: String, default: null },

  addenda: { type: [contractAddendumSchema], default: [] },
  createdAt: { type: Date, default: Date.now }
}, { timestamps: true });

// Bảo vệ mức Schema: chặn xóa trực tiếp hợp đồng đã hoàn tất ký (Signed)
contractSchema.pre(['deleteOne', 'findOneAndDelete'], async function (next) {
  try {
    const opts = this.getOptions ? this.getOptions() : {};
    if (opts && opts._allowTestCleanup) return next();
    const doc = await this.model.findOne(this.getFilter()).select('status contractCode').lean();
    if (doc && doc.status === 'Signed') {
      return next(new Error(`Không được phép xóa hợp đồng đã hoàn tất xác nhận (${doc.contractCode}).`));
    }
    return next();
  } catch (err) {
    return next(err);
  }
});

module.exports = mongoose.model('Contract', contractSchema, 'contracts');
