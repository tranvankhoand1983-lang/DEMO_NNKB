const mongoose = require('mongoose');

const userSchema = new mongoose.Schema({
  id: { type: String, required: true, unique: true },
  fullName: { type: String, required: true },
  name: { type: String },
  email: { type: String, required: true, unique: true },
  password: { type: String, default: null },
  avatar: { type: String, default: null },
  role: { type: String, enum: ['admin', 'staff', 'customer'], default: 'customer' },
  provider: { type: String, default: 'email' },
  phone: { type: String, default: null },
  defaultAddress: { type: String, default: null },
  address: { type: String, default: null },
  newsletterOptin: { type: Boolean, default: false },
  walletBalance: { type: Number, default: 0 },
  passwordUpdatedAt: { type: Date, default: null },
  passwordHistory: {
    type: [
      {
        hash: { type: String, required: true },
        coreHash: { type: String, default: null },
        trigrams: { type: [String], default: [] },
        changedAt: { type: Date, default: Date.now }
      }
    ],
    default: []
  },
  twoFactorEnabled: { type: Boolean, default: false },
  twoFactorSecret: { type: String, default: null },
  failedLoginAttempts: { type: Number, default: 0 },
  firstFailedLoginAt: { type: Date, default: null },
  lockUntil: { type: Date, default: null },
  tokenVersion: { type: Number, default: 0 },
  isActive: { type: Boolean, default: true },
  createdAt: { type: Date, default: Date.now }
}, { timestamps: true });

module.exports = mongoose.model('User', userSchema, 'users');
