const mongoose = require('mongoose');

// Nhật ký kiểm toán hợp đồng dạng Append-Only (chỉ thêm mới, liên kết chuỗi băm Hash-Chain chống sửa/xóa ngầm)
const contractAuditLogSchema = new mongoose.Schema({
  id: { type: String, required: true, unique: true },
  contractId: { type: String, required: true, index: true },
  contractCode: { type: String, required: true, index: true },
  sequence: { type: Number, required: true },
  action: {
    type: String,
    required: true,
    enum: [
      'CREATED',
      'VIEWED',
      'OTP_REQUESTED',
      'OTP_FAILED',
      'CUSTOMER_SIGNED',
      'CUSTOMER_REJECTED',
      'ADMIN_REISSUED',
      'ADMIN_SIGNED',
      'CANCELLED',
      'EXPIRED',
      'ADDENDUM_ADDED',
      'PDF_DOWNLOADED',
      'INTEGRITY_VERIFIED',
      'INTEGRITY_TAMPER_DETECTED',
      'UNAUTHORIZED_ACCESS'
    ],
    index: true
  },
  actorId: { type: String, default: null },
  actorEmail: { type: String, default: null },
  actorRole: { type: String, default: 'system' },
  ip: { type: String, default: '' },
  userAgent: { type: String, default: '' },
  beforeStatus: { type: String, default: null },
  afterStatus: { type: String, default: null },
  details: { type: mongoose.Schema.Types.Mixed, default: null },
  prevHash: { type: String, required: true },
  entryHash: { type: String, required: true },
  createdAt: { type: Date, default: Date.now, index: true }
});

contractAuditLogSchema.index({ contractId: 1, sequence: 1 }, { unique: true });

module.exports = mongoose.model('ContractAuditLog', contractAuditLogSchema, 'contract_audit_logs');
