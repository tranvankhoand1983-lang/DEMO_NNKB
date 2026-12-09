const express = require('express');
const router = express.Router();
const statisticsController = require('../controllers/statisticsController');
const { protect, authorize } = require('../middlewares/authMiddleware');

router.get('/dashboard', protect, authorize('admin', 'staff'), statisticsController.getDashboardStats);
router.get('/revenue', protect, authorize('admin', 'staff'), statisticsController.getRevenueStats);
router.get('/orders', protect, authorize('admin', 'staff'), statisticsController.getOrderStats);
router.get('/products', protect, authorize('admin', 'staff'), statisticsController.getProductStats);
router.get('/customers', protect, authorize('admin', 'staff'), statisticsController.getCustomerStats);

module.exports = router;
