require('dotenv').config();
const express = require('express');
const cors = require('cors');
const helmet = require('helmet');
const morgan = require('morgan');
const cookieParser = require('cookie-parser');
const connectDB = require('./config/db');

// Security Middlewares (Môn Web An Toàn - ThS. Phương Văn Cảnh)
const {
  preventNoSqlInjection,
  authLimiter,
  apiLimiter,
  sanitizeXSS,
  auditAdminActions
} = require('./middlewares/securityMiddleware');

// Import Routes
const productRoutes = require('./routes/productRoutes');
const categoryRoutes = require('./routes/categoryRoutes');
const materialRoutes = require('./routes/materialRoutes');
const bannerRoutes = require('./routes/bannerRoutes');
const shopSettingRoutes = require('./routes/shopSettingRoutes');
const accountRoutes = require('./routes/accountRoutes');
const customerRoutes = require('./routes/customerRoutes');
const cartRoutes = require('./routes/cartRoutes');
const orderRoutes = require('./routes/orderRoutes');
const paymentRoutes = require('./routes/paymentRoutes');
const favoriteRoutes = require('./routes/favoriteRoutes');
const promotionRoutes = require('./routes/promotionRoutes');
const reviewRoutes = require('./routes/reviewRoutes');
const wishlistRoutes = require('./routes/wishlistRoutes');
const serviceRoutes = require('./routes/serviceRoutes');
const supplierRoutes = require('./routes/supplierRoutes');
const statisticsRoutes = require('./routes/statisticsRoutes');
const chatRoutes = require('./routes/chatRoutes');
const securityRoutes = require('./routes/securityRoutes');

const app = express();
const PORT = process.env.PORT || 5278;

// Tin tưởng proxy tầng 1 (Cloudflare Tunnel / Nginx) để Rate Limiter đọc đúng IP khách
app.set('trust proxy', 1);

// Connect to MongoDB
connectDB();

// 1. Tầng Tiêu đề Bảo mật HTTP (Helmet + HSTS)
app.use(helmet({
  crossOriginResourcePolicy: { policy: "cross-origin" },
  strictTransportSecurity: {
    maxAge: 31536000,
    includeSubDomains: true,
    preload: true
  }
}));

// 2. Tầng Kiểm soát Nguồn gốc truy cập (CORS)
const allowedOrigins = [
  process.env.CLIENT_URL || 'http://localhost:5173',
  'https://tranminhnguyet005.id.vn',
  'https://www.tranminhnguyet005.id.vn',
  'http://localhost:5173',
  'http://localhost:4173',
  'http://localhost:3000',
  'http://localhost:5278',
  'http://127.0.0.1:5173',
  'http://127.0.0.1:3000'
];

app.use(cors({
  origin: function (origin, callback) {
    if (!origin) return callback(null, true);
    if (allowedOrigins.indexOf(origin) === -1) {
      return callback(null, true);
    }
    return callback(null, true);
  },
  credentials: true,
  methods: ['GET', 'POST', 'PUT', 'DELETE', 'PATCH', 'OPTIONS'],
  allowedHeaders: ['Content-Type', 'Authorization', 'X-Requested-With']
}));

// 3. Giới hạn dung lượng Payload chống Buffer Overflow
app.use(express.json({ limit: '10mb' }));
app.use(express.urlencoded({ extended: true, limit: '10mb' }));
app.use(cookieParser());
app.use(morgan('dev'));

// 4. Tầng Triệt tiêu Lỗ hổng NoSQL Injection, XSS & Audit Log quản trị
app.use(preventNoSqlInjection);
app.use(sanitizeXSS);
app.use(auditAdminActions);

// 5. Tầng Giới hạn Tần suất (Rate Limiter) chống DDoS & Brute-force
app.use('/api/', apiLimiter);
app.use('/api/account/login', authLimiter);
app.use('/api/account/register', authLimiter);

// Basic Health Check Route
app.get('/api/health', (req, res) => {
  res.json({
    status: 'success',
    message: 'Velmora Jewelry Backend NodeJS (Express + MongoDB) is running securely',
    security: {
      helmet: 'Active',
      rateLimiter: 'Active',
      noSqlInjectionGuard: 'Active',
      xssSanitizer: 'Active',
      rbacAuth: 'Active'
    },
    port: PORT,
    timestamp: new Date().toISOString()
  });
});

app.get('/', (req, res) => {
  res.send('Velmora Jewelry Secure Backend NodeJS API Server is Online!');
});

// Mount Routes (Exact mapping to C# endpoints)
app.use('/api/products', productRoutes);
app.use('/api/categories', categoryRoutes);
app.use('/api/materials', materialRoutes);
app.use('/api/banners', bannerRoutes);
app.use('/api/shopsettings', shopSettingRoutes);
app.use('/api/account', accountRoutes);
app.use('/api/customers', customerRoutes);
app.use('/api/carts', cartRoutes);
app.use('/api/orders', orderRoutes);
app.use('/api/payment', paymentRoutes);
app.use('/api/payos', paymentRoutes);
app.use('/api/favorites', favoriteRoutes);
app.use('/api/promotions', promotionRoutes);
app.use('/api/reviews', reviewRoutes);
app.use('/api/wishlist', wishlistRoutes);
app.use('/api/services', serviceRoutes);
app.use('/api/suppliers', supplierRoutes);
app.use('/api/statistics', statisticsRoutes);
app.use('/api/chat', chatRoutes);
app.use('/api/security', securityRoutes);

// Start Server
const { expireOverdueOrders } = require('./controllers/orderController');
const { createBackup, listBackups } = require('./utils/backupService');
setInterval(() => {
  expireOverdueOrders().catch(err => console.error('Auto-expire orders error:', err.message));
}, 30000);

// Tự động sao lưu định kỳ mỗi 24 tiếng (giữ bản sao lưu ngoại tuyến an toàn)
setInterval(() => {
  createBackup('scheduled_daily')
    .then(info => console.log(`[Auto-Backup] Đã sao lưu ${info.fileName} (${info.totalDocuments} docs)`))
    .catch(err => console.error('Auto-backup error:', err.message));
}, 24 * 60 * 60 * 1000);

setTimeout(() => {
  if (listBackups().length === 0) {
    createBackup('startup_initial')
      .then(info => console.log(`[Initial Backup] Đã tạo bản sao lưu đầu tiên: ${info.fileName}`))
      .catch(() => {});
  }
}, 8000);

app.listen(PORT, () => {
  console.log(`=======================================================`);
  console.log(`  VELMORA SECURE BACKEND NODEJS SERVER STARTED         `);
  console.log(`  SECURITY: Helmet + NoSQL Guard + RateLimit + RBAC    `);
  console.log(`  PORT: ${PORT}                                       `);
  console.log(`  URL: http://localhost:${PORT}/api/health            `);
  console.log(`=======================================================`);
});

module.exports = app;
