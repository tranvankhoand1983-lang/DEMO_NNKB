const express = require('express');
const router = express.Router();
const contractController = require('../controllers/contractController');
const { protect, authorize } = require('../middlewares/authMiddleware');
const {
  contractOtpLimiter,
  contractSignLimiter,
  contractPdfLimiter
} = require('../middlewares/securityMiddleware');

// Toàn bộ API Hợp đồng điện tử bắt buộc xác thực JWT (không có endpoint công khai)
router.use(protect);

// Quản lý mẫu hợp đồng (chỉ Admin)
router.get('/templates', authorize('admin'), contractController.getTemplates);
router.post('/templates', authorize('admin'), contractController.createTemplateVersion);
router.patch('/templates/:id/toggle', authorize('admin'), contractController.toggleTemplateActive);

// Tra cứu phía Khách hàng & theo đơn hàng
router.get('/my-contracts', contractController.getMyContracts);
router.get('/by-order/:orderId', contractController.getContractByOrderId);

// Quản lý hợp đồng phía Admin
router.get('/', authorize('admin'), contractController.getAllContracts);
router.post('/from-order/:orderId', authorize('admin'), contractController.createContractFromOrderAdmin);

// Chi tiết & hành động trên từng hợp đồng (tất cả đều kiểm tra quyền sở hữu/RBAC tại Backend)
router.get('/:id', contractController.getContractById);
router.get('/:id/verify', contractController.verifyContract);
router.get('/:id/pdf', contractPdfLimiter, contractController.downloadContractPdf);
router.get('/:id/audit-logs', contractController.getContractAuditLogs);

router.post('/:id/request-otp', contractOtpLimiter, contractController.requestCustomerOtp);
router.post('/:id/customer-sign', contractSignLimiter, contractController.customerSignContract);
router.post('/:id/reject', contractSignLimiter, contractController.customerRejectContract);

router.post('/:id/admin-sign', authorize('admin'), contractSignLimiter, contractController.adminSignContract);
router.post('/:id/reissue', authorize('admin'), contractController.adminReissueContract);
router.post('/:id/cancel', authorize('admin'), contractController.adminCancelContract);
router.post('/:id/addenda', authorize('admin'), contractController.adminCreateAddendum);

module.exports = router;
