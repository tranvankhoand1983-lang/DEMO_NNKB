const express = require('express');
const router = express.Router();
const contactController = require('../controllers/contactController');
const { protect, optionalAuth, authorize } = require('../middlewares/authMiddleware');
const { contactLimiter } = require('../middlewares/securityMiddleware');

router.post('/', optionalAuth, contactLimiter, contactController.createContactMessage);
router.get('/', protect, authorize('admin', 'staff'), contactController.getContactMessages);
router.patch('/:id/status', protect, authorize('admin', 'staff'), contactController.updateContactStatus);

module.exports = router;
