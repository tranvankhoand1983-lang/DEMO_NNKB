const express = require('express');
const router = express.Router();
const promotionController = require('../controllers/promotionController');
const { protect, optionalAuth, authorize } = require('../middlewares/authMiddleware');

router.get('/', promotionController.getPromotions);
router.get('/available', optionalAuth, promotionController.getAvailablePromotions);
router.get('/my-vouchers', protect, promotionController.getMyVouchers);
router.get('/validate/:code', optionalAuth, promotionController.validatePromotion);
router.get('/:id', promotionController.getPromotionById);
router.post('/save/:id', protect, promotionController.saveVoucher);
router.delete('/save/:id', protect, promotionController.unsaveVoucher);
router.post('/use-voucher', protect, promotionController.useVoucher);
router.post('/', protect, authorize('admin'), promotionController.createPromotion);
router.put('/:id', protect, authorize('admin'), promotionController.updatePromotion);
router.delete('/:id', protect, authorize('admin'), promotionController.deletePromotion);

module.exports = router;
