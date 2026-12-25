const mongoose = require('mongoose');

const contractClauseSchema = new mongoose.Schema({
  code: { type: String, required: true },
  title: { type: String, required: true },
  body: { type: String, required: true }
}, { _id: false });

const contractTemplateSchema = new mongoose.Schema({
  id: { type: String, required: true, unique: true },
  code: { type: String, required: true, index: true },
  version: { type: Number, required: true, default: 1 },
  title: { type: String, required: true },
  sellerInfo: {
    companyName: { type: String, default: 'CÔNG TY TNHH TRANG SỨC CAO CẤP VELMORA' },
    address: { type: String, default: '123 Đường Đồng Khởi, Quận 1, TP. Hồ Chí Minh' },
    phone: { type: String, default: '1900 520 131' },
    email: { type: String, default: 'contact@velmora.com' },
    representative: { type: String, default: 'Đại diện Quản trị VELMORA Jewelry House' },
    taxCode: { type: String, default: 'Đang cập nhật theo hồ sơ doanh nghiệp' }
  },
  preamble: { type: String, default: '' },
  clauses: { type: [contractClauseSchema], default: [] },
  warrantyPolicySummary: { type: String, default: '' },
  isActive: { type: Boolean, default: true, index: true },
  createdBy: { type: String, default: 'system' },
  createdByEmail: { type: String, default: 'system@velmora.com' },
  createdAt: { type: Date, default: Date.now }
}, { timestamps: true });

contractTemplateSchema.index({ code: 1, version: 1 }, { unique: true });

module.exports = mongoose.model('ContractTemplate', contractTemplateSchema, 'contract_templates');
