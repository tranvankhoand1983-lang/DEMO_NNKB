const path = require('path');
const fs = require('fs');
const PDFDocument = require('pdfkit');

const FONT_REGULAR = path.resolve(__dirname, '../assets/fonts/DejaVuSans.ttf');
const FONT_BOLD = path.resolve(__dirname, '../assets/fonts/DejaVuSans-Bold.ttf');

const formatVnd = (n) => `${Math.round(Number(n || 0)).toLocaleString('vi-VN')}₫`;

const formatDateTimeVN = (val) => {
  if (!val) return '—';
  const d = new Date(val);
  if (Number.isNaN(d.getTime())) return String(val);
  return d.toLocaleString('vi-VN', { timeZone: 'Asia/Ho_Chi_Minh' });
};

const STATUS_LABELS = {
  Draft: 'Bản dự thảo',
  PendingCustomer: 'Chờ khách hàng xác nhận',
  PendingAdmin: 'Chờ VELMORA xác nhận',
  Signed: 'Đã hoàn tất xác nhận 2 bên',
  Rejected: 'Khách hàng từ chối',
  Cancelled: 'Đã hủy',
  Expired: 'Hết hạn xác nhận'
};

const METHOD_LABELS = {
  EMAIL_OTP: 'Xác nhận điện tử qua Tài khoản + OTP Email',
  ADMIN_2FA_TOTP: 'Xác nhận Quản trị viên qua 2FA (TOTP)',
  ADMIN_REAUTH_PASSWORD: 'Xác nhận Quản trị viên qua Xác thực lại mật khẩu'
};

// Sinh tệp PDF Hợp đồng điện tử động trên RAM (không ghi ra ổ đĩa tạm Render Free)
const generateContractPdfBuffer = (contract) =>
  new Promise((resolve, reject) => {
    try {
      const doc = new PDFDocument({
        size: 'A4',
        margins: { top: 44, bottom: 48, left: 46, right: 46 },
        info: {
          Title: `Hop dong dien tu ${contract.contractCode} - VELMORA`,
          Author: 'VELMORA Jewelry House',
          Subject: `Hop dong mua ban trang suc dien tu - Don hang ${contract.orderId}`
        }
      });

      const chunks = [];
      doc.on('data', (c) => chunks.push(c));
      doc.on('end', () => resolve(Buffer.concat(chunks)));
      doc.on('error', reject);

      const hasUnicodeFonts = fs.existsSync(FONT_REGULAR) && fs.existsSync(FONT_BOLD);
      if (hasUnicodeFonts) {
        doc.registerFont('VN', FONT_REGULAR);
        doc.registerFont('VN-Bold', FONT_BOLD);
      }
      const fReg = hasUnicodeFonts ? 'VN' : 'Helvetica';
      const fBold = hasUnicodeFonts ? 'VN-Bold' : 'Helvetica-Bold';

      const snap = contract.snapshot || {};
      const seller = snap.seller || {};
      const buyer = snap.buyer || {};
      const ord = snap.order || {};
      const items = Array.isArray(snap.items) ? snap.items : [];
      const clauses = Array.isArray(snap.clauses) ? snap.clauses : [];
      const sigs = Array.isArray(contract.signatures) ? contract.signatures : [];
      const addenda = Array.isArray(contract.addenda) ? contract.addenda : [];

      const pageW = doc.page.width - doc.page.margins.left - doc.page.margins.right;

      // Quốc hiệu & Tiêu đề
      doc.font(fBold).fontSize(10).fillColor('#1c1b19').text('CỘNG HÒA XÃ HỘI CHỦ NGHĨA VIỆT NAM', { align: 'center' });
      doc.font(fReg).fontSize(9.5).text('Độc lập - Tự do - Hạnh phúc', { align: 'center' });
      doc.moveTo(doc.page.width / 2 - 55, doc.y + 3).lineTo(doc.page.width / 2 + 55, doc.y + 3).strokeColor('#c9a96e').lineWidth(1).stroke();
      doc.moveDown(0.9);

      doc.font(fBold).fontSize(14).fillColor('#1c1b19').text((snap.templateTitle || 'HỢP ĐỒNG MUA BÁN TRANG SỨC ĐIỆN TỬ').toUpperCase(), { align: 'center' });
      doc.moveDown(0.3);
      doc.font(fReg).fontSize(9).fillColor('#555555').text(
        `Số hợp đồng: ${contract.contractCode}   |   Mã đơn hàng: ${contract.orderId}   |   Phiên bản: v${contract.currentVersion}`,
        { align: 'center' }
      );
      doc.font(fBold).fontSize(9).fillColor(contract.status === 'Signed' ? '#1e8449' : '#8b6914').text(
        `Trạng thái: ${STATUS_LABELS[contract.status] || contract.status}   •   Ngày lập: ${formatDateTimeVN(contract.createdAt)}`,
        { align: 'center' }
      );
      doc.moveDown(0.8);

      if (snap.preamble) {
        doc.font(fReg).fontSize(8.8).fillColor('#333333').text(snap.preamble, { align: 'justify', lineGap: 2 });
        doc.moveDown(0.6);
      }

      // Thông tin 2 bên
      const drawSectionTitle = (title) => {
        if (doc.y > 720) doc.addPage();
        doc.moveDown(0.35);
        doc.font(fBold).fontSize(10).fillColor('#7a5610').text(title);
        doc.moveTo(doc.page.margins.left, doc.y + 2).lineTo(doc.page.margins.left + pageW, doc.y + 2).strokeColor('#e4dacb').lineWidth(0.8).stroke();
        doc.moveDown(0.35);
      };

      drawSectionTitle('I. THÔNG TIN CÁC BÊN THAM GIA GIAO DỊCH');
      doc.font(fBold).fontSize(9).fillColor('#1c1b19').text('BÊN BÁN (BÊN A): ' + (seller.companyName || 'VELMORA JEWELRY HOUSE'));
      doc.font(fReg).fontSize(8.8).fillColor('#333333')
        .text(`• Địa chỉ: ${seller.address || '—'}`)
        .text(`• Điện thoại: ${seller.phone || '—'}   |   Email: ${seller.email || '—'}`)
        .text(`• Đại diện: ${seller.representative || '—'}   |   MST: ${seller.taxCode || '—'}`);
      doc.moveDown(0.4);

      doc.font(fBold).fontSize(9).fillColor('#1c1b19').text('BÊN MUA (BÊN B): ' + (buyer.fullName || contract.customerName));
      doc.font(fReg).fontSize(8.8).fillColor('#333333')
        .text(`• Email tài khoản: ${buyer.email || contract.customerEmail}`)
        .text(`• Số điện thoại: ${buyer.phone || '—'}`)
        .text(`• Địa chỉ nhận hàng: ${buyer.address || '—'}`);

      // Bảng sản phẩm
      drawSectionTitle('II. CHI TIẾT SẢN PHẨM & GIÁ TRỊ GIAO DỊCH');
      items.forEach((it, idx) => {
        if (doc.y > 730) doc.addPage();
        doc.font(fBold).fontSize(8.8).fillColor('#1c1b19').text(
          `${idx + 1}. ${it.name}${it.sku ? ` (SKU: ${it.sku})` : ''}`
        );
        doc.font(fReg).fontSize(8.4).fillColor('#444444').text(
          `   Chất liệu: ${it.materialName || 'Trang sức cao cấp'}  |  Kích cỡ: ${it.size || 'Tiêu chuẩn'}  |  SL: ${it.quantity} × ${formatVnd(it.unitPrice)} = ${formatVnd(it.lineTotal)}`
        );
        if (it.warrantyTerms) {
          doc.font(fReg).fontSize(8.1).fillColor('#666666').text(`   Bảo hành: ${it.warrantyTerms}`);
        }
        doc.moveDown(0.2);
      });

      doc.moveDown(0.2);
      doc.font(fReg).fontSize(8.8).fillColor('#222222')
        .text(`Tạm tính tiền hàng: ${formatVnd(ord.subtotal)}`, { align: 'right' })
        .text(`Phí vận chuyển (${ord.shippingMethod || 'Tiêu chuẩn'}): ${formatVnd(ord.shippingFee)}`, { align: 'right' });
      if (Number(ord.discountAmount || 0) > 0) {
        doc.text(`Giảm giá (${ord.discountCode || 'Ưu đãi'}): -${formatVnd(ord.discountAmount)}`, { align: 'right' });
      }
      doc.font(fBold).fontSize(10).fillColor('#7a5610')
        .text(`TỔNG GIÁ TRỊ ĐÃ THANH TOÁN: ${formatVnd(ord.totalAmount)}`, { align: 'right' });
      doc.moveDown(0.25);
      doc.font(fReg).fontSize(8.5).fillColor('#333333').text(
        `Phương thức thanh toán: ${String(ord.paymentMethod || '').toUpperCase()}  |  Trạng thái: ${ord.paymentStatus || 'Paid'}  |  Thời điểm thanh toán: ${formatDateTimeVN(ord.paidAt)}${ord.paymentTransactionId ? `  |  Mã GD: ${ord.paymentTransactionId}` : ''}`
      );

      // Điều khoản
      drawSectionTitle('III. ĐIỀU KHOẢN THỎA THUẬN & CHÍNH SÁCH BẢO HÀNH');
      clauses.forEach((cl) => {
        if (doc.y > 720) doc.addPage();
        doc.font(fBold).fontSize(9).fillColor('#1c1b19').text(cl.title);
        doc.font(fReg).fontSize(8.5).fillColor('#333333').text(cl.body, { align: 'justify', lineGap: 1.8 });
        doc.moveDown(0.35);
      });

      // Bằng chứng xác nhận điện tử
      drawSectionTitle('IV. XÁC NHẬN ĐIỆN TỬ HAI BÊN & DẤU VÂN TAY TOÀN VẸN');
      const custSig = sigs.find((s) => s.role === 'customer');
      const admSig = sigs.find((s) => s.role === 'admin');

      doc.font(fBold).fontSize(8.8).fillColor('#1c1b19').text('1. Xác nhận của Bên Mua (Khách hàng):');
      if (custSig) {
        doc.font(fReg).fontSize(8.4).fillColor('#1e8449')
          .text(`   ✓ Đã xác nhận bởi: ${custSig.actorName} (${custSig.actorEmail})`)
          .text(`   • Thời gian: ${formatDateTimeVN(custSig.signedAt)}  |  Phiên bản ký: v${custSig.versionNumber}`)
          .text(`   • Phương thức: ${METHOD_LABELS[custSig.method] || custSig.method}`);
      } else {
        doc.font(fReg).fontSize(8.4).fillColor('#888888').text('   (Chưa xác nhận)');
      }
      doc.moveDown(0.3);

      doc.font(fBold).fontSize(8.8).fillColor('#1c1b19').text('2. Xác nhận của Bên Bán (Đại diện VELMORA):');
      if (admSig) {
        doc.font(fReg).fontSize(8.4).fillColor('#1e8449')
          .text(`   ✓ Đã xác nhận bởi: ${admSig.actorName} (${admSig.actorEmail})`)
          .text(`   • Thời gian: ${formatDateTimeVN(admSig.signedAt)}  |  Phiên bản ký: v${admSig.versionNumber}`)
          .text(`   • Phương thức: ${METHOD_LABELS[admSig.method] || admSig.method}`);
      } else {
        doc.font(fReg).fontSize(8.4).fillColor('#888888').text('   (Chưa xác nhận)');
      }

      // Phụ lục nếu có
      if (addenda.length > 0) {
        drawSectionTitle('V. PHỤ LỤC ĐIỀU CHỈNH / THANH LÝ SAU KÝ');
        addenda.forEach((ad, idx) => {
          if (doc.y > 720) doc.addPage();
          doc.font(fBold).fontSize(8.8).fillColor('#1c1b19').text(`${idx + 1}. [${ad.addendumCode}] ${ad.title}`);
          doc.font(fReg).fontSize(8.3).fillColor('#333333')
            .text(`   • Lý do: ${ad.reason}`)
            .text(`   • Nội dung: ${ad.details || '—'}${ad.refundAmount > 0 ? ` | Số tiền hoàn: ${formatVnd(ad.refundAmount)}` : ''}`)
            .text(`   • Người lập: ${ad.createdByEmail || ad.createdBy} lúc ${formatDateTimeVN(ad.createdAt)}`)
            .text(`   • SHA-256 phụ lục: ${ad.addendumHashSha256}`);
          doc.moveDown(0.25);
        });
      }

      // Khung dấu vân tay chống chỉnh sửa
      if (doc.y > 710) doc.addPage();
      doc.moveDown(0.5);
      const boxY = doc.y;
      doc.roundedRect(doc.page.margins.left, boxY, pageW, 64, 4).fillAndStroke('#faf7f2', '#e4dacb');
      doc.fillColor('#1c1b19').font(fBold).fontSize(8.2).text(
        'THÔNG TIN TOÀN VẸN DỮ LIỆU (XÁC NHẬN ĐIỆN TỬ NÂNG CAO — KHÔNG THAY THẾ CHỮ KÝ SỐ CA CÔNG CỘNG)',
        doc.page.margins.left + 10,
        boxY + 8,
        { width: pageW - 20 }
      );
      doc.font(fReg).fontSize(7.6).fillColor('#444444')
        .text(`• Mã băm toàn vẹn nội dung (SHA-256): ${contract.contentHashSha256}`, doc.page.margins.left + 10, boxY + 23, { width: pageW - 20 })
        .text(`• Dấu niêm phong máy chủ (HMAC-SHA256): ${String(contract.integritySeal || '').slice(0, 32)}... (kiểm tra đối chiếu tại hệ thống VELMORA)`, doc.page.margins.left + 10, boxY + 36, { width: pageW - 20 })
        .text(`• Lưu ý: Mọi thay đổi trực tiếp vào dữ liệu sau khi ký sẽ làm sai lệch mã băm và bị cảnh báo ngay lập tức.`, doc.page.margins.left + 10, boxY + 49, { width: pageW - 20 });

      doc.end();
    } catch (err) {
      reject(err);
    }
  });

module.exports = { generateContractPdfBuffer, STATUS_LABELS };
