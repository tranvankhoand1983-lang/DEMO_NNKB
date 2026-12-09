const express = require('express');
const router = express.Router();
const materialController = require('../controllers/materialController');
const { protect, authorize } = require('../middlewares/authMiddleware');

router.get('/', materialController.getMaterials);
router.get('/:id', materialController.getMaterialById);
router.post('/', protect, authorize('admin'), materialController.createMaterial);
router.put('/:id', protect, authorize('admin'), materialController.updateMaterial);
router.delete('/:id', protect, authorize('admin'), materialController.deleteMaterial);

module.exports = router;
