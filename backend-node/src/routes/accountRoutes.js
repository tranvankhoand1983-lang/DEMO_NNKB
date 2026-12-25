const express = require('express');
const router = express.Router();
const accountController = require('../controllers/accountController');
const { protect, optionalAuth } = require('../middlewares/authMiddleware');
const {
  forgotPasswordLimiter,
  resetPasswordLimiter,
  captchaGenerateLimiter,
  loginRequestLimiter
} = require('../middlewares/securityMiddleware');

router.get('/captcha', captchaGenerateLimiter, accountController.getCaptcha);
router.post('/register', accountController.register);
router.post('/login', loginRequestLimiter, accountController.login);
router.post('/force-change-password', accountController.forceChangePassword);
router.post('/google-login', accountController.googleLogin);
router.post('/logout', optionalAuth, accountController.logout);
router.get('/profile', protect, accountController.getProfile);
router.put('/profile', protect, accountController.updateProfile);
router.put('/change-password', protect, accountController.changePassword);
router.post('/change-password', protect, accountController.changePassword);
router.post('/forgot-password', forgotPasswordLimiter, accountController.forgotPassword);
router.get('/reset-password/verify', accountController.verifyResetToken);
router.post('/reset-password', resetPasswordLimiter, accountController.resetPassword);

module.exports = router;
