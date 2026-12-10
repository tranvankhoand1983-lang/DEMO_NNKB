const mongoose = require('mongoose');

const securityLogSchema = new mongoose.Schema({
  eventType: {
    type: String,
    required: true,
    index: true
  },
  severity: {
    type: String,
    enum: ['info', 'warning', 'critical'],
    default: 'info',
    index: true
  },
  actorId: { type: String, default: null },
  actorEmail: { type: String, default: null },
  actorRole: { type: String, default: null },
  ip: { type: String, default: '' },
  method: { type: String, default: '' },
  path: { type: String, default: '' },
  statusCode: { type: Number, default: 200 },
  message: { type: String, default: '' },
  metadata: { type: mongoose.Schema.Types.Mixed, default: null },
  createdAt: { type: Date, default: Date.now, index: true }
});

module.exports = mongoose.model('SecurityLog', securityLogSchema, 'security_logs');
