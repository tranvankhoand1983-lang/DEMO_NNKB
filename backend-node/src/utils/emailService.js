const crypto = require('crypto');
const nodemailer = require('nodemailer');
const EmailLog = require('../models/EmailLog');

const getFrontendBaseUrl = () => {
  const raw = process.env.FRONTEND_URL || process.env.CLIENT_URL || 'https://tranminhnguyet005.id.vn';
  return String(raw).replace(/\/+$/, '');
};

const isSmtpConfigured = () => {
  return Boolean(process.env.SMTP_HOST && process.env.SMTP_USER && process.env.SMTP_PASS);
};

const isEmailConfigured = () => {
  return Boolean(
    process.env.BREVO_API_KEY ||
    process.env.RESEND_API_KEY ||
    process.env.EMAIL_WEBHOOK_URL ||
    isSmtpConfigured()
  );
};

const parseSender = () => {
  const rawFrom = String(process.env.SMTP_FROM || '').trim();
  const fallbackEmail = String(process.env.EMAIL_FROM || process.env.SMTP_USER || 'no-reply@tranminhnguyet005.id.vn').trim();
  const match = rawFrom.match(/^"?([^"<]+?)"?\s*<([^>]+)>$/);
  if (match) {
    return { name: match[1].trim(), email: match[2].trim(), formatted: `"${match[1].trim()}" <${match[2].trim()}>` };
  }
  const email = rawFrom.includes('@') ? rawFrom : fallbackEmail;
  return { name: 'VELMORA Jewelry', email, formatted: `"VELMORA Jewelry" <${email}>` };
};

let cachedTransporter = null;
const getTransporter = () => {
  if (!isSmtpConfigured()) return null;
  if (cachedTransporter) return cachedTransporter;

  const port = Number(process.env.SMTP_PORT) || 587;
  const secure = process.env.SMTP_SECURE === 'true' || port === 465;

  cachedTransporter = nodemailer.createTransport({
    host: process.env.SMTP_HOST,
    port,
    secure,
    auth: {
      user: String(process.env.SMTP_USER || '').trim(),
      pass: String(process.env.SMTP_PASS || '').replace(/\s+/g, '')
    },
    connectionTimeout: 6000,
    greetingTimeout: 6000
  });
  return cachedTransporter;
};

// Gửi email qua HTTPS (cổng 443 — không bị Render Free chặn SMTP) hoặc fallback sang SMTP cục bộ
const deliverEmail = async ({ to, subject, text, html }) => {
  const sender = parseSender();

  // Ưu tiên 1: Brevo HTTP API (miễn phí 300 email/ngày qua HTTPS 443, chỉ cần xác minh Gmail sender)
  if (process.env.BREVO_API_KEY) {
    const resp = await fetch('https://api.brevo.com/v3/smtp/email', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'api-key': String(process.env.BREVO_API_KEY).trim()
      },
      body: JSON.stringify({
        sender: { name: sender.name, email: sender.email },
        to: [{ email: to }],
        subject,
        htmlContent: html,
        textContent: text || subject
      })
    });
    if (!resp.ok) {
      const errBody = await resp.text().catch(() => '');
      throw new Error(`Brevo API error (${resp.status}): ${errBody.slice(0, 180)}`);
    }
    return { provider: 'brevo_http' };
  }

  // Ưu tiên 2: Resend HTTP API (miễn phí 3.000 email/tháng qua HTTPS 443)
  if (process.env.RESEND_API_KEY) {
    const resp = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${String(process.env.RESEND_API_KEY).trim()}`
      },
      body: JSON.stringify({
        from: process.env.RESEND_FROM || sender.formatted,
        to: [to],
        subject,
        html,
        text: text || subject
      })
    });
    if (!resp.ok) {
      const errBody = await resp.text().catch(() => '');
      throw new Error(`Resend API error (${resp.status}): ${errBody.slice(0, 180)}`);
    }
    return { provider: 'resend_http' };
  }

  // Ưu tiên 3: Google Apps Script Webhook (gửi bằng chính Gmail qua HTTPS 443)
  if (process.env.EMAIL_WEBHOOK_URL) {
    const resp = await fetch(String(process.env.EMAIL_WEBHOOK_URL).trim(), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        secret: process.env.EMAIL_WEBHOOK_SECRET || '',
        to,
        subject,
        text: text || subject,
        html,
        senderName: sender.name
      })
    });
    const bodyText = await resp.text().catch(() => '');
    if (!resp.ok || (bodyText && bodyText.includes('"ok":false'))) {
      throw new Error(`Email Webhook error (${resp.status}): ${bodyText.slice(0, 180)}`);
    }
    return { provider: 'gmail_webhook' };
  }

  // Fallback 4: Nodemailer SMTP (chạy trực tiếp ở máy local / máy chủ mở cổng 587/465)
  const transporter = getTransporter();
  if (!transporter) {
    throw new Error('Chưa cấu hình dịch vụ gửi email');
  }
  await transporter.sendMail({
    from: sender.formatted,
    to,
    subject,
    text: text || subject,
    html
  });
  return { provider: 'smtp' };
};

const escapeHtml = (str) =>
  String(str || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#039;');

const formatVnd = (n) => `${new Intl.NumberFormat('vi-VN').format(Math.round(Number(n) || 0))}₫`;

const wrapEmailHtml = ({ title, greeting, bodyHtml, ctaLabel, ctaUrl, footerNote }) => `
<!DOCTYPE html>
<html lang="vi">
<head><meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1.0"></head>
<body style="margin:0;padding:0;background:#f7f5f2;font-family:'Segoe UI',Arial,sans-serif;color:#2c2c2c;">
  <table width="100%" cellpadding="0" cellspacing="0" style="padding:32px 16px;">
    <tr>
      <td align="center">
        <table width="600" cellpadding="0" cellspacing="0" style="max-width:600px;width:100%;background:#ffffff;border:1px solid #e8e2d9;border-radius:6px;overflow:hidden;">
          <tr>
            <td style="background:#1c1b19;padding:24px 32px;text-align:center;">
              <div style="font-family:Georgia,serif;font-size:24px;letter-spacing:6px;color:#ffffff;">VELMORA</div>
              <div style="font-size:10px;letter-spacing:3px;color:#c9a96e;margin-top:4px;">JEWELRY HOUSE</div>
            </td>
          </tr>
          <tr>
            <td style="padding:32px;">
              <h2 style="margin:0 0 16px;font-size:20px;color:#1c1b19;">${escapeHtml(title)}</h2>
              <p style="margin:0 0 14px;font-size:14px;line-height:1.6;">${greeting}</p>
              <div style="font-size:14px;line-height:1.65;color:#444;">${bodyHtml}</div>
              ${ctaUrl ? `
              <div style="margin:28px 0;text-align:center;">
                <a href="${escapeHtml(ctaUrl)}" style="display:inline-block;background:#c9a96e;color:#ffffff;text-decoration:none;padding:13px 28px;font-size:13px;font-weight:600;letter-spacing:1px;border-radius:3px;">
                  ${escapeHtml(ctaLabel || 'Xem chi tiết')}
                </a>
              </div>
              <p style="font-size:12px;color:#888;word-break:break-all;">Nếu nút không hoạt động, hãy sao chép đường dẫn sau: <a href="${escapeHtml(ctaUrl)}" style="color:#a88749;">${escapeHtml(ctaUrl)}</a></p>
              ` : ''}
            </td>
          </tr>
          <tr>
            <td style="background:#faf8f5;padding:18px 32px;border-top:1px solid #eee;font-size:12px;color:#888;text-align:center;">
              ${escapeHtml(footerNote || 'Email tự động từ hệ thống VELMORA Jewelry House. Vui lòng không chia sẻ liên kết cá nhân của bạn.')}
            </td>
          </tr>
        </table>
      </td>
    </tr>
  </table>
</body>
</html>
`;

// Gửi email có chống trùng (eventKey unique) và lưu EmailLog đầy đủ
const sendTrackedEmail = async ({
  recipientEmail,
  recipientUserId = null,
  emailType,
  subject,
  htmlBody,
  textBody = '',
  referenceId = null,
  eventKey
}) => {
  if (!recipientEmail || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(String(recipientEmail).trim())) {
    return { skipped: true, reason: 'invalid_email' };
  }

  const normalizedEmail = String(recipientEmail).trim().toLowerCase();
  const key = eventKey || `${emailType}:${referenceId || crypto.randomUUID()}`;

  // Chống gửi trùng theo eventKey
  let logDoc;
  try {
    logDoc = await EmailLog.create({
      id: crypto.randomUUID(),
      recipientEmail: normalizedEmail,
      recipientUserId,
      emailType,
      subject,
      htmlBody,
      textBody,
      referenceId,
      eventKey: key,
      status: isEmailConfigured() ? 'pending' : 'skipped_unconfigured',
      attempts: 0
    });
  } catch (err) {
    if (err && err.code === 11000) {
      const existing = await EmailLog.findOne({ eventKey: key }).lean();
      return { duplicate: true, log: existing };
    }
    throw err;
  }

  if (!isEmailConfigured()) {
    logDoc.status = 'skipped_unconfigured';
    logDoc.lastError = 'Chưa cấu hình Email API (BREVO_API_KEY / RESEND_API_KEY / EMAIL_WEBHOOK_URL) hoặc SMTP';
    await logDoc.save();
    return { sent: false, configured: false, log: logDoc };
  }

  try {
    logDoc.attempts += 1;
    await deliverEmail({
      to: normalizedEmail,
      subject,
      text: textBody || subject,
      html: htmlBody
    });
    logDoc.status = 'sent';
    logDoc.sentAt = new Date();
    logDoc.lastError = null;
    await logDoc.save();
    return { sent: true, configured: true, log: logDoc };
  } catch (err) {
    logDoc.status = 'failed';
    logDoc.lastError = err.message || 'Email send error';
    await logDoc.save();
    console.error(`[EmailService] Gửi email thất bại (${normalizedEmail}):`, err.message);
    return { sent: false, configured: true, error: err.message, log: logDoc };
  }
};

// Gửi email khi cửa hàng nhắn tin cho khách hàng
const sendStoreChatReplyEmail = async ({ customer, conversationId, messageId, previewText }) => {
  if (!customer || !customer.email) return { skipped: true };
  const baseUrl = getFrontendBaseUrl();
  const chatUrl = `${baseUrl}/messages?conversation=${encodeURIComponent(conversationId)}`;
  const customerName = customer.fullName || customer.name || 'Quý khách';
  const snippet = String(previewText || '').slice(0, 180);

  const subject = 'VELMORA - Bạn có tin nhắn mới từ cửa hàng.';
  const htmlBody = wrapEmailHtml({
    title: 'Bạn có tin nhắn mới từ cửa hàng VELMORA',
    greeting: `Xin chào <strong>${escapeHtml(customerName)}</strong>,`,
    bodyHtml: `
      <p>Cửa hàng <strong>VELMORA</strong> vừa gửi cho bạn một tin nhắn mới:</p>
      ${snippet ? `<blockquote style="margin:14px 0;padding:12px 16px;background:#faf8f5;border-left:3px solid #c9a96e;color:#333;font-style:italic;">"${escapeHtml(snippet)}${previewText && previewText.length > 180 ? '...' : ''}"</blockquote>` : ''}
      <p>Bạn có thể truy cập hệ thống để xem đầy đủ nội dung và phản hồi trực tiếp với cửa hàng.</p>
    `,
    ctaLabel: 'Xem tin nhắn',
    ctaUrl: chatUrl
  });

  const textBody = `Xin chào ${customerName},\nCửa hàng VELMORA vừa gửi cho bạn một tin nhắn mới.\nNội dung: ${snippet}\nXem tin nhắn tại: ${chatUrl}`;

  return sendTrackedEmail({
    recipientEmail: customer.email,
    recipientUserId: customer.id,
    emailType: 'store_chat_reply',
    subject,
    htmlBody,
    textBody,
    referenceId: conversationId,
    eventKey: `email:store_chat_reply:${messageId}`
  });
};

// Gửi email thông báo sự kiện đơn hàng / thanh toán / hủy / hoàn tiền
const sendOrderEventEmail = async ({ customer, orderSnapshot, conversationId, eventKey, subject, headline, summaryHtml }) => {
  const email = customer?.email || orderSnapshot?.email;
  if (!email) return { skipped: true };

  const baseUrl = getFrontendBaseUrl();
  const chatUrl = conversationId
    ? `${baseUrl}/messages?conversation=${encodeURIComponent(conversationId)}`
    : `${baseUrl}/orders`;
  const orderUrl = `${baseUrl}/orders`;
  const customerName = customer?.fullName || customer?.name || orderSnapshot?.recipientName || 'Quý khách';

  const itemsRows = (orderSnapshot?.items || [])
    .map(
      (it) => `
      <tr>
        <td style="padding:8px 6px;border-bottom:1px solid #eee;font-size:13px;">${escapeHtml(it.name)}${it.size ? ` <span style="color:#888;">(${escapeHtml(it.size)})</span>` : ''}</td>
        <td style="padding:8px 6px;border-bottom:1px solid #eee;text-align:center;font-size:13px;">${it.quantity}</td>
        <td style="padding:8px 6px;border-bottom:1px solid #eee;text-align:right;font-size:13px;">${formatVnd(it.lineTotal)}</td>
      </tr>`
    )
    .join('');

  const htmlBody = wrapEmailHtml({
    title: headline,
    greeting: `Xin chào <strong>${escapeHtml(customerName)}</strong>,`,
    bodyHtml: `
      ${summaryHtml}
      <div style="margin:18px 0;padding:14px 16px;background:#faf8f5;border:1px solid #ece6dc;border-radius:4px;">
        <div style="font-size:13px;margin-bottom:6px;"><strong>Mã đơn hàng:</strong> ${escapeHtml(orderSnapshot.orderId)}</div>
        ${orderSnapshot.transactionId ? `<div style="font-size:13px;margin-bottom:6px;"><strong>Mã giao dịch:</strong> ${escapeHtml(orderSnapshot.transactionId)}</div>` : ''}
        <div style="font-size:13px;margin-bottom:6px;"><strong>Trạng thái đơn hàng:</strong> ${escapeHtml(orderSnapshot.orderStatus)}</div>
        <div style="font-size:13px;margin-bottom:6px;"><strong>Trạng thái thanh toán:</strong> ${escapeHtml(orderSnapshot.paymentStatus)}</div>
        <div style="font-size:13px;"><strong>Phương thức thanh toán:</strong> ${escapeHtml(orderSnapshot.paymentMethod)}</div>
      </div>
      ${itemsRows ? `
      <table width="100%" cellpadding="0" cellspacing="0" style="border-collapse:collapse;margin:14px 0;">
        <thead>
          <tr style="background:#f3efe9;">
            <th style="padding:8px 6px;text-align:left;font-size:12px;">Sản phẩm</th>
            <th style="padding:8px 6px;text-align:center;font-size:12px;">SL</th>
            <th style="padding:8px 6px;text-align:right;font-size:12px;">Thành tiền</th>
          </tr>
        </thead>
        <tbody>${itemsRows}</tbody>
      </table>
      ` : ''}
      <div style="text-align:right;font-size:13px;line-height:1.8;">
        <div>Tổng tiền hàng: <strong>${formatVnd(orderSnapshot.subtotal)}</strong></div>
        <div>Phí vận chuyển: <strong>${formatVnd(orderSnapshot.shippingFee)}</strong></div>
        ${orderSnapshot.discountAmount > 0 ? `<div>Giảm giá: <strong>-${formatVnd(orderSnapshot.discountAmount)}</strong></div>` : ''}
        <div style="font-size:15px;color:#a88749;margin-top:4px;">Tổng cộng: <strong>${formatVnd(orderSnapshot.totalAmount)}</strong></div>
      </div>
      <p style="margin-top:16px;font-size:12px;color:#666;">Bạn cũng có thể theo dõi tất cả đơn hàng tại: <a href="${escapeHtml(orderUrl)}" style="color:#a88749;">Đơn hàng của tôi</a>.</p>
    `,
    ctaLabel: 'Xem thông báo trong hộp thoại',
    ctaUrl: chatUrl
  });

  const textBody = `${headline}\nMã đơn hàng: ${orderSnapshot.orderId}\nTrạng thái: ${orderSnapshot.orderStatus}\nThanh toán: ${orderSnapshot.paymentStatus}\nTổng tiền: ${formatVnd(orderSnapshot.totalAmount)}\nXem chi tiết: ${chatUrl}`;

  return sendTrackedEmail({
    recipientEmail: email,
    recipientUserId: customer?.id || null,
    emailType: orderSnapshot.eventType || 'order_event',
    subject,
    htmlBody,
    textBody,
    referenceId: orderSnapshot.orderId,
    eventKey: `email:${eventKey}`
  });
};

// Gửi email chứa liên kết đặt lại mật khẩu dùng 1 lần (hiệu lực 15 phút, KHÔNG bao giờ gửi mật khẩu thô qua email)
const sendPasswordResetEmail = async ({ user, resetToken, tokenId }) => {
  if (!user || !user.email || !resetToken) return { skipped: true };
  const baseUrl = getFrontendBaseUrl();
  const resetUrl = `${baseUrl}/reset-password?token=${encodeURIComponent(resetToken)}`;
  const customerName = user.fullName || user.name || 'Quý khách';

  const subject = 'VELMORA - Yêu cầu đặt lại mật khẩu tài khoản';
  const htmlBody = wrapEmailHtml({
    title: 'Đặt lại mật khẩu tài khoản VELMORA',
    greeting: `Xin chào <strong>${escapeHtml(customerName)}</strong>,`,
    bodyHtml: `
      <p>Chúng tôi vừa nhận được yêu cầu đặt lại mật khẩu cho tài khoản <strong>${escapeHtml(user.email)}</strong>.</p>
      <p>Vui lòng nhấn nút bên dưới để thiết lập mật khẩu mới. Liên kết này chỉ <strong>sử dụng một lần</strong> và sẽ <strong>hết hạn sau 15 phút</strong>:</p>
      <p style="margin-top:14px;font-size:13px;color:#777;">Nếu bạn không thực hiện yêu cầu này, hãy bỏ qua email này — mật khẩu hiện tại của bạn vẫn an toàn và không bị thay đổi.</p>
    `,
    ctaLabel: 'Đặt Lại Mật Khẩu',
    ctaUrl: resetUrl,
    footerNote: 'Vì lý do bảo mật, VELMORA không bao giờ gửi mật khẩu qua email. Không chia sẻ liên kết đặt lại mật khẩu này cho bất kỳ ai.'
  });

  const textBody = `Xin chào ${customerName},\nBạn vừa yêu cầu đặt lại mật khẩu cho tài khoản VELMORA (${user.email}).\nTruy cập liên kết sau trong vòng 15 phút (dùng 1 lần) để đặt mật khẩu mới:\n${resetUrl}\nNếu bạn không yêu cầu, vui lòng bỏ qua email này.`;

  return sendTrackedEmail({
    recipientEmail: user.email,
    recipientUserId: user.id,
    emailType: 'password_reset',
    subject,
    htmlBody,
    textBody,
    referenceId: tokenId,
    eventKey: `email:password_reset:${tokenId}`
  });
};

// Thử gửi lại các email từng thất bại (tối đa 3 lần)
const retryFailedEmails = async () => {
  if (!isEmailConfigured()) return { retried: 0, succeeded: 0 };

  const failedLogs = await EmailLog.find({
    status: 'failed',
    attempts: { $lt: 3 }
  }).limit(10);

  let succeeded = 0;
  for (const log of failedLogs) {
    try {
      log.attempts += 1;
      await deliverEmail({
        to: log.recipientEmail,
        subject: log.subject,
        text: log.textBody || log.subject,
        html: log.htmlBody
      });
      log.status = 'sent';
      log.sentAt = new Date();
      log.lastError = null;
      await log.save();
      succeeded++;
    } catch (err) {
      log.lastError = err.message || 'Retry failed';
      await log.save();
    }
  }
  return { retried: failedLogs.length, succeeded };
};

module.exports = {
  isSmtpConfigured,
  isEmailConfigured,
  getFrontendBaseUrl,
  sendTrackedEmail,
  sendStoreChatReplyEmail,
  sendOrderEventEmail,
  sendPasswordResetEmail,
  retryFailedEmails
};
