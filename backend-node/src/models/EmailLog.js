const mongoose = require('mongoose');

const emailLogSchema = new mongoose.Schema({
  id: { type: String, required: true, unique: true },
  recipientEmail: { type: String, required: true, index: true },
  recipientUserId: { type: String, default: null },
  emailType: { type: String, required: true },
  subject: { type: String, required: true },
  htmlBody: { type: String, default: '' },
  textBody: { type: String, default: '' },
  referenceId: { type: String, default: null },
  eventKey: { type: String, required: true, unique: true },
  status: {
    type: String,
    enum: ['pending', 'sent', 'failed', 'skipped_unconfigured'],
    default: 'pending',
    index: true
  },
  attempts: { type: Number, default: 0 },
  lastError: { type: String, default: null },
  sentAt: { type: Date, default: null },
  createdAt: { type: Date, default: Date.now, index: true }
});

module.exports = mongoose.model('EmailLog', emailLogSchema, 'email_logs');
