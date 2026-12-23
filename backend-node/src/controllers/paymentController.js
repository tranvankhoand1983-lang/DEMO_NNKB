const crypto = require('crypto');
const Order = require('../models/Order');
const Product = require('../models/Product');
const { verifyPayOSSignature, recordSecurityEvent } = require('../middlewares/securityMiddleware');
const {
  notifyPaymentConfirmed,
  notifyPaymentFailed,
  notifyOrderCancelled
} = require('../utils/orderEventService');

const restoreOrderStock = async (items) => {
  for (const item of (items || [])) {
    if (!item.variantId) continue;
    const prod = await Product.findOne({ 'variants.id': Number(item.variantId) });
    if (!prod) continue;
    const v = prod.variants.find(vr => Number(vr.id) === Number(item.variantId));
    if (v) {
      v.stockQuantity = (v.stockQuantity || 0) + Number(item.quantity || 1);
      v.inStock = v.stockQuantity > 0;
    }
    prod.stockQuantity = prod.variants.reduce((s, vr) => s + (vr.stockQuantity || 0), 0);
    prod.inStock = prod.stockQuantity > 0;
    await prod.save();
  }
};

// Tạo chữ ký chuẩn PayOS Payment Request v2
const signPayOSCreateRequest = ({ amount, cancelUrl, description, orderCode, returnUrl }, checksumKey) => {
  const raw = `amount=${amount}&cancelUrl=${cancelUrl}&description=${description}&orderCode=${orderCode}&returnUrl=${returnUrl}`;
  return crypto.createHmac('sha256', checksumKey).update(raw).digest('hex');
};

// Chỉ cho phép URL return/cancel thuộc tên miền hợp lệ của VELMORA (chống open redirect / giả mạo returnUrl)
const resolveSafeFrontendUrl = (req) => {
  const defaultUrl = (process.env.FRONTEND_URL || process.env.CLIENT_URL || 'http://localhost:5173').replace(/\/+$/, '');
  const reqOrigin = typeof req.headers.origin === 'string' ? req.headers.origin.trim().replace(/\/+$/, '') : '';
  if (!reqOrigin) return defaultUrl;
  const allowed = [
    process.env.FRONTEND_URL,
    process.env.CLIENT_URL,
    'https://tranminhnguyet005.id.vn',
    'https://www.tranminhnguyet005.id.vn',
    'http://localhost:5173',
    'http://localhost:4173',
    'http://localhost:3000',
    'http://127.0.0.1:5173',
    'http://127.0.0.1:3000'
  ].filter(Boolean).map((u) => String(u).replace(/\/+$/, ''));
  if (allowed.includes(reqOrigin) || /^https:\/\/([a-z0-9-]+\.)?velmora-jewelry\.pages\.dev$/i.test(reqOrigin)) {
    return reqOrigin;
  }
  return defaultUrl;
};

// Kiểm tra quyền chính chủ đơn hàng (chống IDOR trên API thanh toán, vẫn tương thích đơn guest)
const verifyOrderPaymentAccess = (order, req, res) => {
  if (!order.userId || order.userId === 'guest') return true;
  if (!req.user) {
    res.status(401).json({ success: false, message: 'Vui lòng đăng nhập để thao tác thanh toán cho đơn hàng này.' });
    return false;
  }
  const role = String(req.user.role || '').toLowerCase();
  if (role !== 'admin' && role !== 'staff' && order.userId !== req.user.id) {
    recordSecurityEvent({
      eventType: 'PAYMENT_IDOR_BLOCKED',
      severity: 'warning',
      actorId: req.user.id,
      actorEmail: req.user.email,
      actorRole: req.user.role,
      ip: req.ip,
      method: req.method,
      path: req.originalUrl,
      statusCode: 403,
      message: `Chặn truy cập trái phép thanh toán đơn hàng ${order.id} không thuộc tài khoản ${req.user.email}`
    });
    res.status(403).json({ success: false, message: 'Bạn không có quyền truy cập thanh toán cho đơn hàng này.' });
    return false;
  }
  return true;
};

exports.createPaymentLink = async (req, res) => {
  try {
    const { orderId, description } = req.body || {};
    const targetOrderId = orderId || req.params.orderId;

    const order = await Order.findOne({ id: targetOrderId });
    if (!order) return res.status(404).json({ message: 'Không tìm thấy đơn hàng' });
    if (!verifyOrderPaymentAccess(order, req, res)) return;

    if (String(order.paymentStatus || '').toLowerCase() === 'paid') {
      return res.status(400).json({ message: 'Đơn hàng này đã được thanh toán.' });
    }
    if ((order.orderStatus || order.status) === 'Hủy') {
      return res.status(400).json({ message: 'Đơn hàng đã bị hủy, không thể khởi tạo thanh toán.' });
    }

    const clientId = process.env.PAYOS_CLIENT_ID;
    const apiKey = process.env.PAYOS_API_KEY;
    const checksumKey = process.env.PAYOS_CHECKSUM_KEY;

    if (!clientId || !apiKey || !checksumKey) {
      return res.status(500).json({ message: 'Thiếu cấu hình PayOS (ClientId, ApiKey, ChecksumKey)' });
    }

    const frontendUrl = resolveSafeFrontendUrl(req);
    const orderCode = Date.now() % 1_000_000_000;
    // Luôn lấy số tiền chính xác từ Database (tuyệt đối KHÔNG dùng amount từ Frontend gửi lên)
    const payAmount = Math.round(Number(order.totalAmount || order.total || 0));
    if (!Number.isFinite(payAmount) || payAmount <= 0) {
      return res.status(400).json({ message: 'Số tiền thanh toán của đơn hàng không hợp lệ.' });
    }
    const payDesc = String(description || targetOrderId).slice(0, 25);
    const cancelUrl = `${frontendUrl}/orders`;
    const returnUrl = `${frontendUrl}/checkout/success?orderId=${encodeURIComponent(targetOrderId)}`;

    const signature = signPayOSCreateRequest(
      { amount: payAmount, cancelUrl, description: payDesc, orderCode, returnUrl },
      checksumKey
    );

    const payload = {
      orderCode,
      amount: payAmount,
      description: payDesc,
      items: [
        {
          name: `Don hang ${targetOrderId}`,
          quantity: 1,
          price: payAmount
        }
      ],
      cancelUrl,
      returnUrl,
      signature
    };

    const payosResp = await fetch('https://api-merchant.payos.vn/v2/payment-requests', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-client-id': clientId,
        'x-api-key': apiKey
      },
      body: JSON.stringify(payload)
    });

    const payosJson = await payosResp.json();
    if (!payosResp.ok || payosJson.code !== '00' || !payosJson.data?.checkoutUrl) {
      console.error('PayOS API Error:', payosJson);
      return res.status(500).json({
        message: 'Không thể tạo link thanh toán PayOS',
        error: payosJson.desc || payosJson.message || 'PayOS error'
      });
    }

    order.paymentStatus = 'Pending';
    order.orderStatus = 'Chờ thanh toán';
    order.status = 'Chờ thanh toán';
    order.paymentOrderCode = orderCode;
    if (!order.paymentExpiresAt) {
      order.paymentExpiresAt = new Date(Date.now() + 24 * 60 * 60 * 1000);
    }
    await order.save();

    return res.json({
      url: payosJson.data.checkoutUrl,
      orderCode
    });
  } catch (err) {
    console.error('PayOS Error:', err.message);
    return res.status(500).json({ message: 'Không thể tạo link thanh toán PayOS', error: err.message });
  }
};

// POST /api/payos/webhook — Xác thực chữ ký số HMAC-SHA256 trước khi cập nhật đơn hàng
exports.handleWebhook = async (req, res) => {
  try {
    const { data, signature, code } = req.body || {};
    const checksumKey = process.env.PAYOS_CHECKSUM_KEY;

    if (!data || !signature) {
      return res.status(400).json({ success: false, message: 'Thiếu dữ liệu hoặc chữ ký webhook' });
    }
    if (!checksumKey) {
      console.error('[SECURITY ALERT] Thiếu PAYOS_CHECKSUM_KEY — từ chối xử lý webhook không thể xác thực chữ ký!');
      return res.status(500).json({ success: false, message: 'Server missing PayOS checksum configuration' });
    }
    const isValid = verifyPayOSSignature(data, checksumKey, signature);
    if (!isValid) {
      console.warn('[SECURITY ALERT] Chữ ký HMAC-SHA256 webhook PayOS không hợp lệ!');
      recordSecurityEvent({
        eventType: 'INVALID_PAYOS_SIGNATURE',
        severity: 'critical',
        ip: req.ip,
        method: 'POST',
        path: '/api/payos/webhook',
        statusCode: 401,
        message: 'Chặn Webhook PayOS giả mạo (sai chữ ký HMAC-SHA256)'
      });
      return res.status(401).json({ success: false, message: 'Invalid HMAC-SHA256 signature' });
    }

    const orderId = data.description;
    const webhookOrderCode = data.orderCode ? Number(data.orderCode) : null;
    let order = orderId ? await Order.findOne({ id: orderId }) : null;
    if (!order && webhookOrderCode) {
      order = await Order.findOne({ paymentOrderCode: webhookOrderCode });
    }
    if (!order) return res.json({ success: false, message: 'Order not found' });
    if (order.paymentOrderCode && webhookOrderCode && Number(order.paymentOrderCode) !== webhookOrderCode) {
      recordSecurityEvent({
        eventType: 'PAYOS_ORDERCODE_MISMATCH',
        severity: 'critical',
        ip: req.ip,
        method: 'POST',
        path: '/api/payos/webhook',
        statusCode: 400,
        message: `Chặn Webhook PayOS lệch orderCode (${webhookOrderCode}) so với đơn ${order.id} (${order.paymentOrderCode})`
      });
      return res.status(400).json({ success: false, message: 'Order code mismatch' });
    }

    const expectedAmount = Math.round(Number(order.totalAmount || order.total || 0));
    const paidAmount = Number(data.amount || 0);

    if ((code || data.code) === '00') {
      if (paidAmount < expectedAmount) {
        recordSecurityEvent({
          eventType: 'PAYOS_AMOUNT_MISMATCH',
          severity: 'critical',
          ip: req.ip,
          method: 'POST',
          path: '/api/payos/webhook',
          statusCode: 400,
          message: `Số tiền webhook PayOS (${paidAmount}) nhỏ hơn giá trị đơn ${order.id} (${expectedAmount})`
        });
        return res.status(400).json({ success: false, message: 'Amount mismatch' });
      }
      if (order.paymentStatus !== 'Paid') {
        order.paymentStatus = 'Paid';
        order.orderStatus = 'Chờ lấy hàng';
        order.status = 'Chờ lấy hàng';
        order.paidAt = new Date();
        order.paymentDate = order.paidAt;
        order.paymentTransactionId = data.reference || (webhookOrderCode ? String(webhookOrderCode) : order.paymentTransactionId);
        await order.save();
      }
      // Chống trùng lặp bằng eventKey payment_paid:<orderId> kể cả khi PayOS gửi webhook nhiều lần
      await notifyPaymentConfirmed(order, {
        transactionId: order.paymentTransactionId,
        source: 'payos'
      }).catch((e) => console.error('[PayOS Webhook Notify Error]:', e.message));
    } else if (order.paymentStatus !== 'Paid' && order.orderStatus !== 'Hủy') {
      order.paymentStatus = 'Failed';
      order.orderStatus = 'Hủy';
      order.status = 'Hủy';
      order.cancelledBy = 'system';
      order.cancelReason = data.desc || 'Giao dịch thanh toán trực tuyến thất bại';
      order.cancelledAt = new Date();
      await restoreOrderStock(order.items);
      await order.save();

      await notifyPaymentFailed(order, order.cancelReason).catch(() => {});
      await notifyOrderCancelled(order, {
        cancelledBy: 'system',
        cancelReason: order.cancelReason,
        wasPaid: false,
        refundCompleted: false
      }).catch(() => {});
    }

    res.json({ success: true });
  } catch (err) {
    res.json({ success: false, message: err.message });
  }
};

exports.checkStatus = async (req, res) => {
  try {
    const order = await Order.findOne({ id: req.params.orderId });
    if (!order) return res.status(404).json({ message: 'Không tìm thấy đơn hàng' });
    if (!verifyOrderPaymentAccess(order, req, res)) return;
    res.json({
      id: order.id,
      orderStatus: order.orderStatus,
      paymentStatus: order.paymentStatus,
      paymentTransactionId: order.paymentTransactionId || null
    });
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
};

// GET /api/payos/sync-status?orderId=... — Xác minh trực tiếp qua PayOS REST API v2 (KHÔNG tin tham số URL status=PAID)
exports.syncStatus = async (req, res) => {
  try {
    const { orderId } = req.query;
    if (!orderId) return res.status(400).json({ success: false, message: 'Thiếu orderId' });
    const order = await Order.findOne({ id: String(orderId) });
    if (!order) return res.status(404).json({ success: false, message: 'Không tìm thấy đơn hàng' });
    if (!verifyOrderPaymentAccess(order, req, res)) return;

    const clientId = process.env.PAYOS_CLIENT_ID;
    const apiKey = process.env.PAYOS_API_KEY;

    // Xác minh trạng thái giao dịch thật trực tiếp từ máy chủ PayOS bằng paymentOrderCode
    if (order.paymentOrderCode && clientId && apiKey) {
      try {
        const verifyRes = await fetch(
          `https://api-merchant.payos.vn/v2/payment-requests/${order.paymentOrderCode}`,
          {
            method: 'GET',
            headers: {
              'x-client-id': clientId,
              'x-api-key': apiKey
            }
          }
        );
        const verifyJson = await verifyRes.json();
        const remoteStatus = String(verifyJson?.data?.status || '').toUpperCase();
        const remotePaidAmount = Number(verifyJson?.data?.amountPaid ?? verifyJson?.data?.amount ?? 0);
        const expectedAmount = Math.round(Number(order.totalAmount || order.total || 0));

        if (verifyRes.ok && verifyJson.code === '00' && remoteStatus === 'PAID' && remotePaidAmount >= expectedAmount) {
          const txRef =
            verifyJson.data?.transactions?.[0]?.reference ||
            verifyJson.data?.id ||
            String(order.paymentOrderCode);
          if (order.paymentStatus !== 'Paid') {
            order.paymentStatus = 'Paid';
            order.orderStatus = 'Chờ lấy hàng';
            order.status = 'Chờ lấy hàng';
            order.paidAt = new Date();
            order.paymentDate = order.paidAt;
            order.paymentTransactionId = txRef;
            await order.save();
          }
          await notifyPaymentConfirmed(order, { transactionId: txRef, source: 'payos' }).catch(() => {});
        } else if (
          verifyRes.ok &&
          verifyJson.code === '00' &&
          (remoteStatus === 'CANCELLED' || remoteStatus === 'EXPIRED') &&
          order.paymentStatus !== 'Paid' &&
          order.orderStatus !== 'Hủy'
        ) {
          order.paymentStatus = 'Failed';
          order.orderStatus = 'Hủy';
          order.status = 'Hủy';
          order.cancelledBy = 'system';
          order.cancelReason = 'Giao dịch thanh toán trực tuyến đã bị hủy hoặc hết hạn';
          order.cancelledAt = new Date();
          await restoreOrderStock(order.items);
          await order.save();
          await notifyPaymentFailed(order, order.cancelReason).catch(() => {});
          await notifyOrderCancelled(order, {
            cancelledBy: 'system',
            cancelReason: order.cancelReason,
            wasPaid: false,
            refundCompleted: false
          }).catch(() => {});
        }
      } catch (verifyErr) {
        console.error('[PayOS Verify API Error]:', verifyErr.message);
      }
    }

    res.json({
      success: true,
      verifiedByGateway: Boolean(order.paymentOrderCode && clientId && apiKey),
      paymentStatus: order.paymentStatus,
      orderStatus: order.orderStatus
    });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
};
