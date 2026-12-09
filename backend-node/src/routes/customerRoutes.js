const express = require('express');
const router = express.Router();
const customerController = require('../controllers/customerController');
const { protect, authorize } = require('../middlewares/authMiddleware');

router.get('/', protect, authorize('admin', 'staff'), customerController.getCustomers);
router.get('/users', protect, authorize('admin', 'staff'), customerController.getCustomers);
router.get('/search', protect, authorize('admin', 'staff'), customerController.searchCustomers);
router.get('/stats', protect, authorize('admin', 'staff'), customerController.getCustomerStats);
router.get('/users/:id', protect, authorize('admin', 'staff'), customerController.getCustomerById);
router.get('/:id', protect, authorize('admin', 'staff'), customerController.getCustomerById);
router.put('/:id', protect, authorize('admin'), customerController.updateCustomer);
router.patch('/:id/toggle-status', protect, authorize('admin'), customerController.toggleStatus);
router.delete('/:id', protect, authorize('admin'), customerController.deleteCustomer);

module.exports = router;
