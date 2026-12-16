const express = require('express');
const router = express.Router();
const reviewController = require('../controllers/reviewController');
const { protect, authorize } = require('../middlewares/authMiddleware');

router.get('/product/:id', reviewController.getReviewsByProduct);
router.get('/eligibility/:productId', protect, reviewController.checkReviewEligibility);
router.get('/admin/all', protect, authorize('admin', 'staff'), reviewController.getAllReviewsAdmin);
router.post('/', protect, reviewController.createReview);
router.put('/:id', protect, reviewController.updateReview);
router.delete('/:id', protect, reviewController.deleteReview);

module.exports = router;
