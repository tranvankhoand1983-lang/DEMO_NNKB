const express = require('express');
const router = express.Router();
const notificationController = require('../controllers/notificationController');
const { protect, authorize } = require('../middlewares/authMiddleware');

router.get('/', protect, notificationController.getNotifications);
router.patch('/read-all', protect, notificationController.markAllAsRead);
router.patch('/:id/read', protect, notificationController.markAsRead);

router.get('/email-logs', protect, authorize('admin', 'staff'), notificationController.getEmailLogs);
router.post('/email-logs/retry', protect, authorize('admin'), notificationController.triggerEmailRetry);
router.post('/check-expiring-vouchers', protect, authorize('admin'), notificationController.triggerExpiringVoucherCheck);

module.exports = router;
