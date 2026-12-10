const crypto = require('crypto');
const Order = require('../models/Order');
const Product = require('../models/Product');
const { verifyPayOSSignature } = require('../middlewares/securityMiddleware');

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

    const frontendUrl =
      process.env.FRONTEND_URL ||
      process.env.CLIENT_URL ||
      (process.env.NODE_ENV === 'production' ? '' : 'http://localhost:5173');
    if (!frontendUrl) {
      return res.status(500).json({ message: 'Thiếu cấu hình FRONTEND_URL cho liên kết thanh toán' });
    }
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
        return res.status(401).json({ success: false, message: 'Invalid HMAC-SHA256 signature' });
      }
    }

    const orderId = data.description;
    if (!orderId) return res.json({ success: false, message: 'No orderId in description' });

    const order = await Order.findOne({ id: orderId });
    if (!order) return res.json({ success: false, message: 'Order not found' });

    if ((code || data.code) === '00') {
      if (order.paymentStatus !== 'Paid') {
        order.paymentStatus = 'Paid';
        order.orderStatus = 'Chờ lấy hàng';
        order.status = 'Chờ lấy hàng';
        order.paidAt = new Date();
        order.paymentDate = order.paidAt;
        await order.save();
      }
    } else if (order.paymentStatus !== 'Paid' && order.orderStatus !== 'Hủy') {
      order.paymentStatus = 'Failed';
      order.orderStatus = 'Hủy';
      order.status = 'Hủy';
      await restoreOrderStock(order.items);
      await order.save();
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
      paymentStatus: order.paymentStatus
    });
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
};

exports.syncStatus = async (req, res) => {
  if (process.env.NODE_ENV === 'production') {
    return res.status(403).json({
      success: false,
      message: 'Endpoint sync-status bị vô hiệu hóa trên production. Trạng thái thanh toán được cập nhật qua webhook PayOS có xác thực chữ ký.'
    });
  }
  try {
    const { orderId, status } = req.query;
    const order = await Order.findOne({ id: orderId });
    if (!order) return res.status(404).json({ success: false, message: 'Không tìm thấy đơn hàng' });

    if (status === 'PAID' && order.paymentStatus !== 'Paid') {
      order.paymentStatus = 'Paid';
      order.orderStatus = 'Chờ lấy hàng';
      order.status = 'Chờ lấy hàng';
      order.paidAt = new Date();
      order.paymentDate = order.paidAt;
      await order.save();
    } else if (status === 'CANCELLED' && order.paymentStatus !== 'Paid' && order.orderStatus !== 'Hủy') {
      order.paymentStatus = 'Failed';
      order.orderStatus = 'Hủy';
      order.status = 'Hủy';
      await restoreOrderStock(order.items);
      await order.save();
    }

    res.json({
      success: true,
      paymentStatus: order.paymentStatus,
      orderStatus: order.orderStatus
    });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
};
