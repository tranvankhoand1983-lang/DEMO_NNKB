const { Server } = require('socket.io');
const jwt = require('jsonwebtoken');
const User = require('../models/User');

let ioInstance = null;

const parseCookieToken = (cookieHeader) => {
  if (!cookieHeader || typeof cookieHeader !== 'string') return null;
  const parts = cookieHeader.split(';');
  for (const part of parts) {
    const idx = part.indexOf('=');
    if (idx === -1) continue;
    const k = part.slice(0, idx).trim();
    const v = part.slice(idx + 1).trim();
    if (k === 'token') return decodeURIComponent(v);
  }
  return null;
};

const initSocketServer = (httpServer, allowedOrigins = []) => {
  ioInstance = new Server(httpServer, {
    cors: {
      origin: (origin, cb) => {
        if (!origin) return cb(null, true);
        if (allowedOrigins.includes(origin) || /^https:\/\/([a-z0-9-]+\.)?velmora-jewelry\.pages\.dev$/i.test(origin)) {
          return cb(null, true);
        }
        return cb(new Error('Unauthorized Socket origin'));
      },
      credentials: true,
      methods: ['GET', 'POST']
    },
    transports: ['websocket', 'polling']
  });

  // Xác thực JWT trước khi cho kết nối Socket.IO
  ioInstance.use(async (socket, next) => {
    try {
      const authToken = socket.handshake?.auth?.token;
      const cookieToken = parseCookieToken(socket.handshake?.headers?.cookie);
      const token = authToken || cookieToken;
      if (!token) {
        return next(new Error('Unauthorized: missing token'));
      }
      const decoded = jwt.verify(token, process.env.JWT_SECRET);
      if (decoded.purpose === 'force_password_change' || decoded.purpose === 'login_2fa') {
        return next(new Error('Unauthorized: incomplete login verification'));
      }
      const user = await User.findOne({ id: decoded.id || decoded.userId }).select('-password -passwordHistory -twoFactorSecret');
      if (!user || user.isActive === false) {
        return next(new Error('Unauthorized: user not active'));
      }
      if (typeof decoded.tv === 'number' && decoded.tv !== (user.tokenVersion || 0)) {
        return next(new Error('Unauthorized: session revoked'));
      }
      socket.user = {
        id: user.id,
        email: user.email,
        fullName: user.fullName || user.name || 'User',
        role: (user.role || 'customer').toLowerCase()
      };
      next();
    } catch {
      next(new Error('Unauthorized: invalid token'));
    }
  });

  ioInstance.on('connection', (socket) => {
    const { id, role } = socket.user;
    socket.join(`user:${id}`);
    if (role === 'admin' || role === 'staff') {
      socket.join('store:admins');
    }

    socket.on('disconnect', () => {});
  });

  return ioInstance;
};

const getIO = () => ioInstance;

const emitToUser = (userId, event, payload) => {
  if (!ioInstance || !userId) return;
  ioInstance.to(`user:${userId}`).emit(event, payload);
};

const emitToStore = (event, payload) => {
  if (!ioInstance) return;
  ioInstance.to('store:admins').emit(event, payload);
};

module.exports = {
  initSocketServer,
  getIO,
  emitToUser,
  emitToStore
};
