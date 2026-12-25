const crypto = require('crypto');
const Contract = require('../models/Contract');
const ContractTemplate = require('../models/ContractTemplate');
const ContractAuditLog = require('../models/ContractAuditLog');
const User = require('../models/User');
const Product = require('../models/Product');
const ShopSetting = require('../models/ShopSetting');
const Notification = require('../models/Notification');
const { emitToUser, emitToStore } = require('./socketServer');
const { sendTrackedEmail, getFrontendBaseUrl } = require('./emailService');
const {
  GENESIS_HASH,
  computeContractIntegrity,
  computeAddendumIntegrity,
  computeAuditEntryHash
} = require('./contractCrypto');

const CONTRACT_EXPIRY_DAYS = 7;
const DEFAULT_TEMPLATE_CODE = 'VELMORA_SALES_DEFAULT';

const escapeHtml = (str = '') =>
  String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');

const formatVnd = (n) => `${Math.round(Number(n || 0)).toLocaleString('vi-VN')}₫`;

// Tự động tạo mẫu hợp đồng mua bán trang sức mặc định (v1) nếu DB chưa có
const ensureDefaultTemplate = async () => {
  const existing = await ContractTemplate.findOne({ isActive: true }).sort({ version: -1 });
  if (existing) return existing;

  const shop = await ShopSetting.findOne().lean().catch(() => null);
  return ContractTemplate.create({
    id: crypto.randomUUID(),
    code: DEFAULT_TEMPLATE_CODE,
    version: 1,
    title: 'Hợp đồng mua bán trang sức điện tử VELMORA',
    sellerInfo: {
      companyName: 'CÔNG TY TNHH TRANG SỨC CAO CẤP VELMORA',
      address: shop?.address || '123 Đường Đồng Khởi, Quận 1, TP. Hồ Chí Minh',
      phone: shop?.phone || '1900 520 131',
      email: shop?.email || 'contact@velmora.com',
      representative: 'Đại diện Quản trị VELMORA Jewelry House',
      taxCode: '0319888666 (Mẫu hồ sơ doanh nghiệp VELMORA)'
    },
    preamble:
      'Căn cứ Bộ luật Dân sự 2015, Luật Thương mại 2005 và Luật Giao dịch điện tử số 20/2023/QH15; trên cơ sở đơn đặt hàng đã được thanh toán thành công và xác minh trên hệ thống VELMORA, hai bên thống nhất lập Hợp đồng mua bán trang sức điện tử này với các điều khoản dưới đây:',
    clauses: [
      {
        code: 'DIEU_1',
        title: 'Điều 1. Đối tượng hợp đồng & Cam kết chất lượng',
        body: 'Bên Bán cam kết cung cấp đúng chủng loại, mã sản phẩm (SKU), chất liệu, kích cỡ và số lượng trang sức ghi nhận tại Mục II của Hợp đồng này. Toàn bộ sản phẩm đảm bảo đúng mô tả, mới 100% và được kiểm định chất lượng trước khi bàn giao.'
      },
      {
        code: 'DIEU_2',
        title: 'Điều 2. Giá trị giao dịch & Xác nhận thanh toán',
        body: 'Tổng giá trị hợp đồng bao gồm giá sản phẩm, phí vận chuyển và khấu trừ khuyến mãi (nếu có) được tính và đóng băng từ dữ liệu đơn hàng đã được hệ thống xác minh thanh toán thành công. Mọi thay đổi giá bán niêm yết trên website sau thời điểm lập hợp đồng không làm thay đổi giá trị hợp đồng này.'
      },
      {
        code: 'DIEU_3',
        title: 'Điều 3. Giao nhận, kiểm tra hàng & Chuyển giao rủi ro',
        body: 'Bên Bán tổ chức đóng gói bảo mật và giao hàng tới đúng địa chỉ Bên Mua đã cung cấp. Bên Mua có quyền kiểm tra ngoại quan, số lượng và tình trạng niêm phong ngay khi nhận hàng; mọi phản ánh sai sót cần được thông báo qua hệ thống Tin nhắn VELMORA trong vòng 48 giờ kể từ khi nhận hàng.'
      },
      {
        code: 'DIEU_4',
        title: 'Điều 4. Chính sách bảo hành sản phẩm trang sức',
        body: 'Sản phẩm trang sức thuộc hợp đồng này được hưởng chính sách bảo hành làm sạch, đánh bóng miễn phí trọn đời tại hệ thống VELMORA; bảo hành lỗi kỹ thuật và nước xi 06 tháng đối với dòng Vàng / Kim cương / Bạch kim và 03 tháng đối với dòng Bạc. Không áp dụng bảo hành miễn phí cho hư hỏng do va đập mạnh, biến dạng hoặc tiếp xúc hóa chất ăn mòn.'
      },
      {
        code: 'DIEU_5',
        title: 'Điều 5. Đổi trả, hủy đơn & Hoàn tiền',
        body: 'Trường hợp phát sinh hủy đơn hoặc hoàn tiền hợp lệ sau khi hợp đồng đã hoàn tất xác nhận 2 bên, bản gốc hợp đồng được giữ nguyên làm chứng từ lưu trữ và hệ thống sẽ lập Phụ lục thanh lý / hoàn tiền gắn kèm ghi rõ số tiền hoàn trả và thời điểm xử lý.'
      },
      {
        code: 'DIEU_6',
        title: 'Điều 6. Giá trị xác nhận điện tử, bảo vệ dữ liệu & Giải quyết tranh chấp',
        body: 'Hợp đồng này được xác lập dưới dạng thông điệp dữ liệu điện tử thông qua tài khoản xác thực, mã OTP email (Bên Mua) và xác thực tăng cường 2FA/mật khẩu (Bên Bán), được niêm phong bằng mã băm SHA-256 & HMAC-SHA256 để đảm bảo tính toàn vẹn theo Luật Giao dịch điện tử 2023. Dữ liệu cá nhân của Bên Mua chỉ phục vụ mục đích thực hiện hợp đồng, giao nhận và bảo hành theo quy định bảo vệ dữ liệu cá nhân. Mọi tranh chấp ưu tiên giải quyết bằng thương lượng; nếu không đạt thỏa thuận sẽ đưa ra Tòa án có thẩm quyền tại Việt Nam.'
      }
    ],
    warrantyPolicySummary:
      'Làm sạch & đánh bóng miễn phí trọn đời; bảo hành lỗi kỹ thuật/nước xi 06 tháng (Vàng/Kim cương) và 03 tháng (Bạc).',
    isActive: true,
    createdBy: 'system',
    createdByEmail: 'system@velmora.com'
  });
};

// Hàng đợi tuần tự theo từng contractId để chuỗi Hash-Chain Audit Log luôn nối mắt xích chuẩn xác kể cả khi nhiều request đến cùng mili-giây
const auditWriteQueues = new Map();

const runSerializedAudit = (contractId, task) => {
  const prev = auditWriteQueues.get(contractId) || Promise.resolve();
  const next = prev.then(task, task);
  auditWriteQueues.set(contractId, next);
  next.finally(() => {
    if (auditWriteQueues.get(contractId) === next) {
      auditWriteQueues.delete(contractId);
    }
  });
  return next;
};

// Ghi 1 mắt xích mới vào Nhật ký kiểm toán Hash-Chain (Append-Only)
const appendContractAudit = async ({
  contractId,
  contractCode,
  action,
  actorId = null,
  actorEmail = null,
  actorRole = 'system',
  ip = '',
  userAgent = '',
  beforeStatus = null,
  afterStatus = null,
  details = null
}) => {
  return runSerializedAudit(contractId, async () => {
    // Chống phình DB nếu 1 người F5 xem hợp đồng liên tục (chỉ ghi VIEWED tối đa 1 lần mỗi 5 phút/người/hợp đồng)
    if (action === 'VIEWED' && actorId) {
      const fiveMinAgo = new Date(Date.now() - 5 * 60 * 1000);
      const recentView = await ContractAuditLog.findOne({
        contractId,
        action: 'VIEWED',
        actorId,
        createdAt: { $gte: fiveMinAgo }
      }).lean();
      if (recentView) return recentView;
    }

    for (let attempt = 0; attempt < 5; attempt++) {
      const lastLog = await ContractAuditLog.findOne({ contractId }).sort({ sequence: -1 }).lean();
      const nextSeq = lastLog ? Number(lastLog.sequence) + 1 : 1;
      const prevHash = lastLog ? lastLog.entryHash : GENESIS_HASH;
      const now = new Date();
      const entry = {
        id: crypto.randomUUID(),
        contractId,
        contractCode,
        sequence: nextSeq,
        action,
        actorId,
        actorEmail,
        actorRole,
        ip: String(ip || '').slice(0, 64),
        userAgent: String(userAgent || '').slice(0, 220),
        beforeStatus,
        afterStatus,
        details,
        prevHash,
        createdAt: now
      };
      entry.entryHash = computeAuditEntryHash(entry, prevHash);

      try {
        return await ContractAuditLog.create(entry);
      } catch (err) {
        if (err && err.code === 11000 && attempt < 4) {
          continue;
        }
        throw err;
      }
    }
  });
};

const determineWarrantyByMaterial = (materialName = '') => {
  const lower = String(materialName || '').toLowerCase();
  if (lower.includes('bạc') || lower.includes('silver')) {
    return {
      warrantyMonths: 3,
      warrantyTerms: 'Bảo hành lỗi kỹ thuật/nước xi 03 tháng; làm sạch đánh bóng miễn phí trọn đời.'
    };
  }
  return {
    warrantyMonths: 6,
    warrantyTerms: 'Bảo hành lỗi kỹ thuật/nước xi 06 tháng; làm sạch đánh bóng miễn phí trọn đời.'
  };
};

const buildContractCode = (now = new Date()) => {
  const pad = (n) => String(n).padStart(2, '0');
  const datePart = `${String(now.getFullYear()).slice(-2)}${pad(now.getMonth() + 1)}${pad(now.getDate())}`;
  const rand = crypto.randomInt(1000, 9999);
  return `HD-${datePart}-${rand}`;
};

// Gửi thông báo chuông + Socket realtime cho Khách và/hoặc Cửa hàng
const emitContractNotification = async ({ recipientId, recipientRole = 'customer', title, message, link, eventKey }) => {
  try {
    const existing = await Notification.findOne({ eventKey }).lean();
    if (existing) return existing;
    const notif = await Notification.create({
      id: crypto.randomUUID(),
      recipientId,
      recipientRole,
      type: 'contract_event',
      title,
      message,
      link,
      eventKey,
      isRead: false,
      createdAt: new Date()
    });
    if (recipientRole === 'admin') {
      emitToStore('notification:new', { notification: notif });
    } else {
      emitToUser(recipientId, 'notification:new', { notification: notif });
    }
    return notif;
  } catch (err) {
    console.error('[Contract Notification Error]:', err.message);
    return null;
  }
};

// Tự động tạo Hợp đồng mua bán CHỈ SAU KHI đơn hàng đã thanh toán thành công (paymentStatus === 'Paid') & thuộc khách đã đăng nhập
const autoCreateContractForPaidOrder = async (order, { triggeredBy = 'system', actorEmail = null, ip = '', userAgent = '' } = {}) => {
  if (!order || !order.id) return { skipped: true, reason: 'missing_order' };

  // Nguyên tắc bắt buộc: CHỈ tạo hợp đồng sau khi đơn đã được xác minh thanh toán thành công (Paid)
  if (String(order.paymentStatus || '').toLowerCase() !== 'paid') {
    return { skipped: true, reason: 'order_not_paid' };
  }

  // Không tạo hợp đồng điện tử cho khách vãng lai chưa đăng nhập
  if (!order.userId || order.userId === 'guest') {
    return { skipped: true, reason: 'guest_order' };
  }

  // Chống tạo trùng (idempotent theo orderId)
  const existing = await Contract.findOne({ orderId: order.id });
  if (existing) {
    return { skipped: true, reason: 'already_exists', contract: existing };
  }

  const [customer, template, shop] = await Promise.all([
    User.findOne({ id: order.userId }).select('id fullName name email phone address defaultAddress').lean(),
    ensureDefaultTemplate(),
    ShopSetting.findOne().lean().catch(() => null)
  ]);

  if (!customer) {
    return { skipped: true, reason: 'customer_not_found' };
  }

  // Lấy thông tin bổ sung (SKU, chất liệu, danh mục) từ Product trong DB rồi đóng băng thành snapshot bất biến
  const orderItems = Array.isArray(order.items) ? order.items : [];
  const productIds = [...new Set(orderItems.map((i) => Number(i.productId || i.product?.id)).filter(Boolean))];
  const products = productIds.length ? await Product.find({ id: { $in: productIds } }).lean() : [];
  const prodMap = new Map(products.map((p) => [Number(p.id), p]));

  let computedSubtotal = 0;
  const frozenItems = orderItems.map((item) => {
    const pid = Number(item.productId || item.product?.id || 0);
    const prod = prodMap.get(pid);
    const qty = Math.max(1, Number(item.quantity) || 1);
    const unitPrice = Number(item.priceAtPurchase ?? item.product?.price ?? prod?.price ?? 0);
    const lineTotal = unitPrice * qty;
    computedSubtotal += lineTotal;
    const matName = prod?.materialName || prod?.material || 'Trang sức cao cấp';
    const warranty = determineWarrantyByMaterial(matName);
    const variantObj = prod && Array.isArray(prod.variants)
      ? prod.variants.find((v) => Number(v.id) === Number(item.variantId))
      : null;

    return {
      productId: pid,
      variantId: Number(item.variantId || 0),
      sku: variantObj?.sku || prod?.sku || `SP-${pid}`,
      name: item.product?.name || prod?.name || 'Sản phẩm VELMORA',
      categoryName: prod?.categoryName || prod?.category || '',
      materialName: matName,
      size: item.size || variantObj?.size || '',
      quantity: qty,
      unitPrice,
      lineTotal,
      warrantyMonths: warranty.warrantyMonths,
      warrantyTerms: warranty.warrantyTerms
    };
  });

  const shippingFee = Number(order.shippingFee || 0);
  const discountAmount = Number(order.discountAmount || 0);
  const totalAmount = Number(order.totalAmount ?? order.total ?? Math.max(0, computedSubtotal + shippingFee - discountAmount));
  const fullAddress = [order.address, order.apartment, order.city, order.country].filter(Boolean).join(', ')
    || customer.defaultAddress
    || customer.address
    || '';

  const now = new Date();
  let contractCode = buildContractCode(now);
  for (let i = 0; i < 5; i++) {
    const dup = await Contract.exists({ contractCode });
    if (!dup) break;
    contractCode = buildContractCode(now);
  }

  const snapshot = {
    seller: {
      companyName: template.sellerInfo?.companyName || 'CÔNG TY TNHH TRANG SỨC CAO CẤP VELMORA',
      address: shop?.address || template.sellerInfo?.address || '123 Đường Đồng Khởi, Quận 1, TP. Hồ Chí Minh',
      phone: shop?.phone || template.sellerInfo?.phone || '1900 520 131',
      email: shop?.email || template.sellerInfo?.email || 'contact@velmora.com',
      representative: template.sellerInfo?.representative || 'Đại diện Quản trị VELMORA Jewelry House',
      taxCode: template.sellerInfo?.taxCode || ''
    },
    buyer: {
      userId: customer.id,
      fullName: order.recipientName || customer.fullName || customer.name || 'Khách hàng VELMORA',
      email: customer.email,
      phone: order.phone || customer.phone || '',
      address: fullAddress
    },
    order: {
      orderId: order.id,
      orderDate: (order.createdAt ? new Date(order.createdAt) : now).toISOString(),
      paymentMethod: order.paymentMethod || 'payos',
      paymentStatus: 'Paid',
      paymentOrderCode: order.paymentOrderCode || null,
      paymentTransactionId: order.paymentTransactionId || null,
      paidAt: (order.paidAt || order.paymentDate || now).toISOString(),
      shippingMethod: order.shippingMethod || 'standard',
      shippingFee,
      discountCode: order.discountCode || null,
      discountAmount,
      subtotal: computedSubtotal,
      totalAmount
    },
    items: frozenItems,
    templateTitle: template.title,
    preamble: template.preamble,
    clauses: (template.clauses || []).map((c) => ({ code: c.code, title: c.title, body: c.body })),
    warrantyPolicySummary: template.warrantyPolicySummary || ''
  };

  const { contentHashSha256, integritySeal } = computeContractIntegrity({
    contractCode,
    orderId: order.id,
    customerId: customer.id,
    currentVersion: 1,
    snapshot,
    signatures: []
  });

  const expiresAt = new Date(now.getTime() + CONTRACT_EXPIRY_DAYS * 24 * 60 * 60 * 1000);
  const contractId = crypto.randomUUID();

  let created;
  try {
    created = await Contract.create({
      id: contractId,
      contractCode,
      contractType: 'SALES',
      orderId: order.id,
      customerId: customer.id,
      customerEmail: customer.email,
      customerName: snapshot.buyer.fullName,
      status: 'PendingCustomer',
      currentVersion: 1,
      templateId: template.id,
      templateCode: template.code,
      templateVersion: template.version,
      expiresAt,
      snapshot,
      versions: [
        {
          version: 1,
          templateId: template.id,
          templateVersion: template.version,
          snapshot,
          contentHashSha256,
          integritySeal,
          createdAt: now,
          createdBy: triggeredBy,
          note: 'Tự động tạo sau khi đơn hàng thanh toán thành công'
        }
      ],
      signatures: [],
      contentHashSha256,
      integritySeal,
      sealKeyVersion: 'v1',
      sealedAt: now,
      createdAt: now
    });
  } catch (err) {
    if (err && err.code === 11000) {
      const again = await Contract.findOne({ orderId: order.id });
      return { skipped: true, reason: 'already_exists_race', contract: again };
    }
    throw err;
  }

  await appendContractAudit({
    contractId: created.id,
    contractCode: created.contractCode,
    action: 'CREATED',
    actorId: triggeredBy === 'system' ? null : triggeredBy,
    actorEmail: actorEmail || 'system@velmora.com',
    actorRole: triggeredBy === 'system' ? 'system' : 'admin',
    ip,
    userAgent,
    beforeStatus: null,
    afterStatus: 'PendingCustomer',
    details: {
      orderId: order.id,
      totalAmount,
      templateVersion: template.version,
      contentHashSha256
    }
  });

  // Thông báo chuông realtime cho Khách và Admin
  await emitContractNotification({
    recipientId: customer.id,
    recipientRole: 'customer',
    title: `Hợp đồng điện tử ${contractCode} đã sẵn sàng xác nhận`,
    message: `Đơn hàng ${order.id} (${formatVnd(totalAmount)}) đã thanh toán thành công. Vui lòng xem và xác nhận hợp đồng mua bán trang sức.`,
    link: `/contracts?code=${encodeURIComponent(contractCode)}`,
    eventKey: `contract_created:${created.id}`
  });

  await emitContractNotification({
    recipientId: 'store',
    recipientRole: 'admin',
    title: `Tạo mới hợp đồng điện tử ${contractCode}`,
    message: `Đã tự động lập hợp đồng cho đơn ${order.id} của ${snapshot.buyer.fullName} (chờ khách hàng xác nhận).`,
    link: `/admin/contracts?code=${encodeURIComponent(contractCode)}`,
    eventKey: `contract_created_admin:${created.id}`
  });

  // Gửi email mời khách xem & xác nhận hợp đồng
  const baseUrl = getFrontendBaseUrl();
  const contractUrl = `${baseUrl}/contracts?code=${encodeURIComponent(contractCode)}`;
  sendTrackedEmail({
    recipientEmail: customer.email,
    recipientUserId: customer.id,
    emailType: 'contract_created',
    subject: `VELMORA - Hợp đồng điện tử ${contractCode} sẵn sàng xác nhận`,
    htmlBody: `
      <div style="font-family:Segoe UI,Arial,sans-serif;max-width:600px;margin:0 auto;border:1px solid #e4dacb;border-radius:8px;overflow:hidden;">
        <div style="background:#1c1b19;color:#f5ecd8;padding:20px 24px;text-align:center;">
          <div style="letter-spacing:4px;font-size:20px;font-weight:700;">VELMORA</div>
          <div style="font-size:11px;letter-spacing:2px;color:#c9a96e;">JEWELRY HOUSE — E-CONTRACT</div>
        </div>
        <div style="padding:24px;color:#333;font-size:14px;line-height:1.6;">
          <p>Xin chào <strong>${escapeHtml(snapshot.buyer.fullName)}</strong>,</p>
          <p>Đơn hàng <strong>${escapeHtml(order.id)}</strong> của bạn đã được xác nhận thanh toán thành công (${formatVnd(totalAmount)}). Hệ thống đã tự động lập <strong>Hợp đồng mua bán trang sức điện tử số ${escapeHtml(contractCode)}</strong>.</p>
          <p>Vui lòng truy cập tài khoản VELMORA để xem chi tiết điều khoản, bảo hành và thực hiện xác nhận điện tử trong vòng <strong>${CONTRACT_EXPIRY_DAYS} ngày</strong>.</p>
          <div style="text-align:center;margin:22px 0;">
            <a href="${escapeHtml(contractUrl)}" style="display:inline-block;background:#1c1b19;color:#fff;text-decoration:none;padding:12px 24px;border-radius:4px;font-weight:600;">Xem & Xác Nhận Hợp Đồng</a>
          </div>
          <p style="font-size:12px;color:#777;">Mã băm toàn vẹn ban đầu (SHA-256): <code>${contentHashSha256}</code></p>
        </div>
      </div>
    `,
    textBody: `Xin chào ${snapshot.buyer.fullName}, Hợp đồng điện tử ${contractCode} cho đơn hàng ${order.id} đã sẵn sàng. Xem tại: ${contractUrl}`,
    referenceId: created.id,
    eventKey: `email:contract_created:${created.id}`
  }).catch(() => {});

  return { skipped: false, contract: created };
};

// Đồng bộ an toàn khi đơn hàng bị hủy:
// - Nếu hợp đồng chưa ký xong -> chuyển Cancelled
// - Nếu hợp đồng đã Signed -> KHÔNG xóa/sửa bản gốc, tự động lập Phụ lục thanh lý/hủy có niêm phong riêng
const syncContractOnOrderCancelled = async (order, { cancelledBy = 'system', cancelReason = '', refundAmount = 0 } = {}) => {
  if (!order || !order.id) return { skipped: true };
  const contract = await Contract.findOne({ orderId: order.id });
  if (!contract) return { skipped: true };

  if (['Cancelled', 'Expired'].includes(contract.status)) {
    return { skipped: true, reason: 'already_terminal' };
  }

  const now = new Date();
  if (contract.status === 'Signed') {
    const existingLiq = (contract.addenda || []).some((a) => a.type === 'CANCELLATION_LIQUIDATION');
    if (existingLiq) return { skipped: true, reason: 'liquidation_exists' };

    const addendumCode = `PL-${contract.contractCode}-H${(contract.addenda || []).length + 1}`;
    const addendum = {
      addendumCode,
      type: 'CANCELLATION_LIQUIDATION',
      title: 'Phụ lục thanh lý hợp đồng do hủy đơn hàng & hoàn tiền',
      reason: cancelReason || `Đơn hàng ${order.id} đã được hủy bởi ${cancelledBy}`,
      details:
        refundAmount > 0
          ? `Đơn hàng ${order.id} đã bị hủy sau khi hợp đồng được xác nhận. Số tiền ${formatVnd(refundAmount)} đã được hoàn trả về số dư tài khoản khách hàng.`
          : `Đơn hàng ${order.id} đã bị hủy sau khi hợp đồng được xác nhận.`,
      refundAmount: Number(refundAmount || 0),
      createdBy: cancelledBy || 'system',
      createdByEmail: 'system@velmora.com',
      createdByRole: cancelledBy === 'admin' ? 'admin' : 'system',
      createdAt: now,
      parentHashSha256: contract.contentHashSha256
    };
    const adHashes = computeAddendumIntegrity(addendum);
    addendum.addendumHashSha256 = adHashes.addendumHashSha256;
    addendum.integritySeal = adHashes.integritySeal;

    contract.addenda.push(addendum);
    await contract.save();

    await appendContractAudit({
      contractId: contract.id,
      contractCode: contract.contractCode,
      action: 'ADDENDUM_ADDED',
      actorRole: cancelledBy === 'admin' ? 'admin' : 'system',
      beforeStatus: 'Signed',
      afterStatus: 'Signed',
      details: { addendumCode, type: addendum.type, refundAmount: addendum.refundAmount, reason: addendum.reason }
    });

    await emitContractNotification({
      recipientId: contract.customerId,
      recipientRole: 'customer',
      title: `Phụ lục thanh lý cho hợp đồng ${contract.contractCode}`,
      message: `Đơn hàng ${order.id} đã hủy. Bản gốc hợp đồng được giữ nguyên và đã đính kèm phụ lục thanh lý ${addendumCode}.`,
      link: `/contracts?code=${encodeURIComponent(contract.contractCode)}`,
      eventKey: `contract_liquidation:${contract.id}:${addendumCode}`
    });

    return { updated: true, mode: 'addendum_added' };
  }

  const prevStatus = contract.status;
  contract.status = 'Cancelled';
  contract.cancelledBy = cancelledBy || 'system';
  contract.cancelledReason = cancelReason || `Đơn hàng ${order.id} đã bị hủy`;
  contract.cancelledAt = now;
  await contract.save();

  await appendContractAudit({
    contractId: contract.id,
    contractCode: contract.contractCode,
    action: 'CANCELLED',
    actorRole: cancelledBy === 'admin' ? 'admin' : 'system',
    beforeStatus: prevStatus,
    afterStatus: 'Cancelled',
    details: { reason: contract.cancelledReason, orderId: order.id }
  });

  await emitContractNotification({
    recipientId: contract.customerId,
    recipientRole: 'customer',
    title: `Hợp đồng ${contract.contractCode} đã hủy theo đơn hàng`,
    message: `Hợp đồng của đơn ${order.id} đã chuyển sang trạng thái Đã hủy do đơn hàng bị hủy.`,
    link: `/contracts?code=${encodeURIComponent(contract.contractCode)}`,
    eventKey: `contract_cancelled:${contract.id}`
  });

  return { updated: true, mode: 'cancelled' };
};

// Tự động chuyển Expired cho các hợp đồng PendingCustomer quá hạn 7 ngày chưa xác nhận
const expireOverdueContracts = async () => {
  const now = new Date();
  const overdue = await Contract.find({
    status: 'PendingCustomer',
    expiresAt: { $ne: null, $lte: now }
  });
  for (const c of overdue) {
    c.status = 'Expired';
    await c.save();
    await appendContractAudit({
      contractId: c.id,
      contractCode: c.contractCode,
      action: 'EXPIRED',
      actorRole: 'system',
      beforeStatus: 'PendingCustomer',
      afterStatus: 'Expired',
      details: { expiresAt: c.expiresAt }
    });
  }
  return overdue.length;
};

module.exports = {
  CONTRACT_EXPIRY_DAYS,
  ensureDefaultTemplate,
  appendContractAudit,
  autoCreateContractForPaidOrder,
  syncContractOnOrderCancelled,
  expireOverdueContracts,
  emitContractNotification
};
