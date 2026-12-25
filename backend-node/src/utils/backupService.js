const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const User = require('../models/User');
const Category = require('../models/Category');
const Material = require('../models/Material');
const Product = require('../models/Product');
const Order = require('../models/Order');
const Cart = require('../models/Cart');
const Promotion = require('../models/Promotion');
const UserVoucher = require('../models/UserVoucher');
const Banner = require('../models/Banner');
const Review = require('../models/Review');
const ShopSetting = require('../models/ShopSetting');
const Favorite = require('../models/Favorite');
const Wishlist = require('../models/Wishlist');
const Service = require('../models/Service');
const Supplier = require('../models/Supplier');
const Conversation = require('../models/Conversation');
const Message = require('../models/Message');
const Notification = require('../models/Notification');
const EmailLog = require('../models/EmailLog');
const ContactMessage = require('../models/ContactMessage');
const ContractTemplate = require('../models/ContractTemplate');
const Contract = require('../models/Contract');
const ContractAuditLog = require('../models/ContractAuditLog');

const BACKUPS_DIR = path.resolve(__dirname, '../../../database/backups');

const COLLECTIONS = [
  ['users', User],
  ['categories', Category],
  ['materials', Material],
  ['products', Product],
  ['orders', Order],
  ['carts', Cart],
  ['promotions', Promotion],
  ['user_vouchers', UserVoucher],
  ['banners', Banner],
  ['reviews', Review],
  ['shop_settings', ShopSetting],
  ['favorites', Favorite],
  ['wishlist', Wishlist],
  ['services', Service],
  ['suppliers', Supplier],
  ['conversations', Conversation],
  ['messages', Message],
  ['notifications', Notification],
  ['email_logs', EmailLog],
  ['contact_messages', ContactMessage],
  ['contract_templates', ContractTemplate],
  ['contracts', Contract],
  ['contract_audit_logs', ContractAuditLog]
];

const ensureDir = () => {
  if (!fs.existsSync(BACKUPS_DIR)) {
    fs.mkdirSync(BACKUPS_DIR, { recursive: true });
  }
};

const createBackup = async (trigger = 'manual') => {
  ensureDir();
  const data = {};
  const counts = {};
  let totalDocuments = 0;

  for (const [name, Model] of COLLECTIONS) {
    const docs = await Model.find().lean();
    data[name] = docs;
    counts[name] = docs.length;
    totalDocuments += docs.length;
  }

  const dataStr = JSON.stringify(data);
  const checksum = crypto.createHash('sha256').update(dataStr).digest('hex');
  const now = new Date();
  const pad = (n) => String(n).padStart(2, '0');
  const stamp = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}_${pad(now.getHours())}-${pad(now.getMinutes())}-${pad(now.getSeconds())}`;
  const fileName = `backup-${stamp}.json`;
  const filePath = path.join(BACKUPS_DIR, fileName);

  const payload = {
    meta: {
      createdAt: now.toISOString(),
      trigger,
      totalDocuments,
      counts,
      checksumSha256: checksum
    },
    data
  };

  fs.writeFileSync(filePath, JSON.stringify(payload, null, 2), 'utf-8');

  // Giữ tối đa 14 bản sao lưu gần nhất để không đầy ổ đĩa
  const allFiles = fs.readdirSync(BACKUPS_DIR)
    .filter(f => f.startsWith('backup-') && f.endsWith('.json'))
    .sort()
    .reverse();
  for (const old of allFiles.slice(14)) {
    try { fs.unlinkSync(path.join(BACKUPS_DIR, old)); } catch {}
  }

  const stat = fs.statSync(filePath);
  return {
    fileName,
    sizeBytes: stat.size,
    createdAt: payload.meta.createdAt,
    trigger,
    totalDocuments,
    checksumSha256: checksum
  };
};

const listBackups = () => {
  ensureDir();
  const files = fs.readdirSync(BACKUPS_DIR)
    .filter(f => f.startsWith('backup-') && f.endsWith('.json'))
    .sort()
    .reverse();

  return files.map(fileName => {
    const filePath = path.join(BACKUPS_DIR, fileName);
    const stat = fs.statSync(filePath);
    let meta = {};
    try {
      const parsed = JSON.parse(fs.readFileSync(filePath, 'utf-8'));
      meta = parsed.meta || {};
    } catch {}
    return {
      fileName,
      sizeBytes: stat.size,
      createdAt: meta.createdAt || stat.mtime.toISOString(),
      trigger: meta.trigger || 'manual',
      totalDocuments: meta.totalDocuments || 0,
      checksumSha256: meta.checksumSha256 || ''
    };
  });
};

const verifyBackupIntegrity = (fileName) => {
  const safeName = path.basename(fileName);
  const filePath = path.join(BACKUPS_DIR, safeName);
  if (!fs.existsSync(filePath)) throw new Error('File sao lưu không tồn tại');
  const parsed = JSON.parse(fs.readFileSync(filePath, 'utf-8'));
  const computed = crypto.createHash('sha256').update(JSON.stringify(parsed.data || {})).digest('hex');
  const valid = Boolean(parsed.meta?.checksumSha256) && computed === parsed.meta.checksumSha256;
  return { fileName: safeName, valid, expected: parsed.meta?.checksumSha256, computed, totalDocuments: parsed.meta?.totalDocuments || 0 };
};

const restoreBackup = async (fileName) => {
  const check = verifyBackupIntegrity(fileName);
  if (!check.valid) throw new Error('Cảnh báo: Checksum SHA-256 không khớp! File sao lưu đã bị hỏng hoặc bị chỉnh sửa.');
  const filePath = path.join(BACKUPS_DIR, check.fileName);
  const parsed = JSON.parse(fs.readFileSync(filePath, 'utf-8'));
  const restored = {};

  for (const [name, Model] of COLLECTIONS) {
    const docs = parsed.data?.[name];
    if (!Array.isArray(docs)) continue;
    await Model.deleteMany({});
    if (docs.length > 0) {
      await Model.insertMany(docs, { ordered: false });
    }
    restored[name] = docs.length;
  }
  return { fileName: check.fileName, restored };
};

module.exports = {
  BACKUPS_DIR,
  createBackup,
  listBackups,
  verifyBackupIntegrity,
  restoreBackup
};
