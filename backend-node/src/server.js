require('dotenv').config();
const express = require('express');
const mongoose = require('mongoose');
const cors = require('cors');
const helmet = require('helmet');
const morgan = require('morgan');
const cookieParser = require('cookie-parser');
const connectDB = require('./config/db');

// Fail fast in production if required security/database variables are missing
const isProduction = process.env.NODE_ENV === 'production';
if (!process.env.JWT_SECRET) {
  console.error('[FATAL] Missing required environment variable: JWT_SECRET');
  if (isProduction) process.exit(1);
}
if (isProduction && !connectDB.getMongoUri()) {
  console.error('[FATAL] Missing required MongoDB URI (MONGODB_URI / MONGO_URI / MONGO_URL) in production');
  process.exit(1);
}

// Security Middlewares (Môn Web An Toàn - ThS. Phương Văn Cảnh)
const {
  preventNoSqlInjection,
  authLimiter,
  apiLimiter,
  sanitizeXSS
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

const app = express();
const PORT = process.env.PORT || 5278;
const HOST = '0.0.0.0';

// Trust reverse proxy (Railway / Cloudflare) for accurate client IP & Secure cookies
app.set('trust proxy', 1);

// Connect to MongoDB
connectDB();

// 1. Tầng Tiêu đề Bảo mật HTTP (Helmet)
app.use(helmet({
  crossOriginResourcePolicy: { policy: "cross-origin" }
}));

// 2. Tầng Kiểm soát Nguồn gốc truy cập (CORS)
const normalizeOrigin = (url) => String(url || '').trim().replace(/\/+$/, '');
const envOrigins = [process.env.FRONTEND_URL, process.env.CLIENT_URL]
  .filter(Boolean)
  .flatMap((v) => v.split(','))
  .map(normalizeOrigin)
  .filter(Boolean);

const devOrigins = isProduction
  ? []
  : [
      'http://localhost:5173',
      'http://localhost:3000',
      'http://localhost:5278',
      'http://127.0.0.1:5173',
      'http://127.0.0.1:3000'
    ];

const allowedOrigins = Array.from(new Set([...envOrigins, ...devOrigins]));

app.use(cors({
  origin: function (origin, callback) {
    // Allow non-browser / server-to-server / healthcheck requests without Origin header
    if (!origin) return callback(null, true);
    if (allowedOrigins.includes(normalizeOrigin(origin))) {
      return callback(null, true);
    }
    return callback(null, false);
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

// 4. Tầng Triệt tiêu Lỗ hổng NoSQL Injection & XSS
app.use(preventNoSqlInjection);
app.use(sanitizeXSS);

// 5. Tầng Giới hạn Tần suất (Rate Limiter) chống DDoS & Brute-force
app.use('/api/', apiLimiter);
app.use('/api/account/login', authLimiter);
app.use('/api/account/register', authLimiter);

// Basic Health Check Route
app.get('/api/health', (req, res) => {
  const dbReady = mongoose.connection.readyState === 1;
  res.status(dbReady ? 200 : 503).json({
    status: dbReady ? 'success' : 'degraded',
    database: dbReady ? 'connected' : 'disconnected',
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

// Start Server
const { expireOverdueOrders } = require('./controllers/orderController');
setInterval(() => {
  expireOverdueOrders().catch(err => console.error('Auto-expire orders error:', err.message));
}, 30000);

app.listen(PORT, HOST, () => {
  console.log(`=======================================================`);
  console.log(`  VELMORA SECURE BACKEND NODEJS SERVER STARTED         `);
  console.log(`  SECURITY: Helmet + NoSQL Guard + RateLimit + RBAC    `);
  console.log(`  LISTEN: http://${HOST}:${PORT}                       `);
  console.log(`  ENV: ${process.env.NODE_ENV || 'development'}        `);
  console.log(`=======================================================`);
});

module.exports = app;
