const express = require('express');
const router = express.Router();
const paymentController = require('../controllers/paymentController');
const { optionalAuth } = require('../middlewares/authMiddleware');

router.post('/create-payment-link', optionalAuth, paymentController.createPaymentLink);
router.post('/create-payment-link/:orderId', optionalAuth, paymentController.createPaymentLink);
router.post('/webhook', paymentController.handleWebhook);
router.get('/check-status/:orderId', optionalAuth, paymentController.checkStatus);
router.get('/sync-status', optionalAuth, paymentController.syncStatus);

module.exports = router;
