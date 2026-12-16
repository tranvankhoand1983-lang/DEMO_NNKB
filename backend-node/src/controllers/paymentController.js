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

exports.createPaymentLink = async (req, res) => {
  try {
    const { orderId, amount, description } = req.body || {};
    const targetOrderId = orderId || req.params.orderId;

    const order = await Order.findOne({ id: targetOrderId });
    if (!order) return res.status(404).json({ message: 'Không tìm thấy đơn hàng' });

    const clientId = process.env.PAYOS_CLIENT_ID;
    const apiKey = process.env.PAYOS_API_KEY;
    const checksumKey = process.env.PAYOS_CHECKSUM_KEY;

    if (!clientId || !apiKey || !checksumKey) {
      return res.status(500).json({ message: 'Thiếu cấu hình PayOS (ClientId, ApiKey, ChecksumKey)' });
    }

    const reqOrigin = req.headers.origin;
    const frontendUrl = (reqOrigin && /^https?:\/\//.test(reqOrigin))
      ? reqOrigin
      : (process.env.CLIENT_URL || 'http://localhost:5173');
    const orderCode = Date.now() % 1_000_000_000;
    // Dùng giá trị đơn hàng từ DB (chỉ fallback sang amount nếu hợp lệ)
    const payAmount = Math.round(Number(order.totalAmount || amount));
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
    if (checksumKey) {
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
    }

    const orderId = data.description;
    const webhookOrderCode = data.orderCode ? Number(data.orderCode) : null;
    let order = orderId ? await Order.findOne({ id: orderId }) : null;
    if (!order && webhookOrderCode) {
      order = await Order.findOne({ paymentOrderCode: webhookOrderCode });
    }
    if (!order) return res.json({ success: false, message: 'Order not found' });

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
