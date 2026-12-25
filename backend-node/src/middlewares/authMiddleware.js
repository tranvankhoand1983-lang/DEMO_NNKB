const jwt = require('jsonwebtoken');
const User = require('../models/User');

const getSecret = () => {
  const secret = process.env.JWT_SECRET;
  if (!secret) {
    throw new Error('JWT_SECRET environment variable is required');
  }
  return secret;
};

const extractToken = (req) => {
  if (req.headers.authorization && req.headers.authorization.startsWith('Bearer ')) {
    return req.headers.authorization.split(' ')[1];
  }
  if (req.cookies && req.cookies.token) {
    return req.cookies.token;
  }
  return null;
};

const protect = async (req, res, next) => {
  const token = extractToken(req);
  if (!token) {
    return res.status(401).json({ message: 'Chưa đăng nhập, vui lòng đăng nhập để tiếp tục' });
  }

  try {
    const decoded = jwt.verify(token, getSecret());
    if (decoded.purpose === 'force_password_change') {
      return res.status(401).json({ message: 'Vui lòng hoàn tất đổi mật khẩu quản trị định kỳ trước khi tiếp tục.' });
    }
    if (decoded.purpose === 'login_2fa') {
      return res.status(401).json({ message: 'Vui lòng hoàn tất xác thực 2FA trước khi tiếp tục.' });
    }
    const user = await User.findOne({ id: decoded.id || decoded.userId }).select('-password -passwordHistory -twoFactorSecret');
    if (!user) {
      return res.status(401).json({ message: 'Tài khoản không tồn tại trên hệ thống' });
    }
    if (user.isActive === false) {
      return res.status(401).json({ message: 'Tài khoản của bạn đã bị khóa.' });
    }
    if (typeof decoded.tv === 'number' && decoded.tv !== (user.tokenVersion || 0)) {
      return res.status(401).json({ message: 'Phiên đăng nhập đã hết hiệu lực. Vui lòng đăng nhập lại.' });
    }
    req.user = user;
    next();
  } catch (err) {
    return res.status(401).json({ message: 'Token không hợp lệ hoặc đã hết hạn' });
  }
};

// Optional auth: attaches req.user if valid token present, otherwise continues anonymously
const optionalAuth = async (req, res, next) => {
  const token = extractToken(req);
  if (!token) return next();
  try {
    const decoded = jwt.verify(token, getSecret());
    if (decoded.purpose === 'force_password_change' || decoded.purpose === 'login_2fa') return next();
    const user = await User.findOne({ id: decoded.id || decoded.userId }).select('-password -passwordHistory -twoFactorSecret');
    if (
      user &&
      user.isActive !== false &&
      (typeof decoded.tv !== 'number' || decoded.tv === (user.tokenVersion || 0))
    ) {
      req.user = user;
    }
  } catch {
    // Ignore invalid optional token
  }
  next();
};

const authorize = (...roles) => {
  return (req, res, next) => {
    const userRole = req.user && req.user.role ? req.user.role.toLowerCase() : '';
    const allowed = roles.map(r => r.toLowerCase());
    if (!req.user || !allowed.includes(userRole)) {
      return res.status(403).json({ message: 'Bạn không có quyền truy cập chức năng này' });
    }
    next();
  };
};

module.exports = { protect, optionalAuth, authorize };
