const express = require('express');
const router = express.Router();
const orderController = require('../controllers/orderController');
const { protect, optionalAuth, authorize } = require('../middlewares/authMiddleware');

router.get('/', protect, authorize('admin', 'staff'), orderController.getAllOrders);
router.get('/my-orders', protect, orderController.getMyOrders);
router.get('/:id', protect, orderController.getOrderDetails);
router.post('/place-order', optionalAuth, orderController.placeOrder);
router.post('/', optionalAuth, orderController.placeOrder);
router.patch('/:id/status', protect, authorize('admin', 'staff'), orderController.updateOrderStatus);
router.put('/:id', protect, authorize('admin', 'staff'), orderController.updateOrderStatus);
router.patch('/:id/receive', protect, orderController.markOrderAsReceived);
router.patch('/:id/cancel', protect, orderController.cancelOrder);

module.exports = router;
