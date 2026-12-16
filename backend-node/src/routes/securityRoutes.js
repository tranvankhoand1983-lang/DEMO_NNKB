const express = require('express');
const router = express.Router();
const securityController = require('../controllers/securityController');
const { protect, authorize } = require('../middlewares/authMiddleware');

router.use(protect, authorize('admin'));

router.get('/overview', securityController.getOverview);
router.get('/logs', securityController.getLogs);
router.get('/backups', securityController.getBackups);
router.post('/backups', securityController.triggerBackup);
router.post('/backups/verify', securityController.verifyBackup);
router.get('/backups/:fileName/download', securityController.downloadBackup);
router.post('/2fa/setup', securityController.setup2FA);
router.post('/2fa/enable', securityController.enable2FA);
router.post('/2fa/disable', securityController.disable2FA);
router.post('/admin-password', securityController.updateStrongAdminPassword);

module.exports = router;
