const express = require('express');
const router = express.Router();
const messageController = require('../controllers/messageController');
const { protect, authorize } = require('../middlewares/authMiddleware');

// Customer endpoints
router.get('/my-conversation', protect, messageController.getMyConversation);
router.post('/send', protect, messageController.sendCustomerMessage);
router.get('/unread-summary', protect, messageController.getUnreadSummary);
router.patch('/conversations/:conversationId/read', protect, messageController.markConversationRead);

// Store / Admin endpoints
router.get('/admin/conversations', protect, authorize('admin', 'staff'), messageController.listAdminConversations);
router.get('/admin/conversations/:conversationId', protect, authorize('admin', 'staff'), messageController.getAdminConversationDetail);
router.post('/admin/conversations/:conversationId/reply', protect, authorize('admin', 'staff'), messageController.replyToCustomer);

module.exports = router;
