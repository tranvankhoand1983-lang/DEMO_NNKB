const Product = require('../models/Product');
const Category = require('../models/Category');
const Material = require('../models/Material');
const Promotion = require('../models/Promotion');
const ShopSetting = require('../models/ShopSetting');

const removeDiacritics = (str = '') =>
  String(str)
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/đ/g, 'd')
    .replace(/Đ/g, 'D');

const normalizeText = (str = '') =>
  removeDiacritics(str)
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

const formatVnd = (n) => `${Math.round(Number(n || 0)).toLocaleString('vi-VN')}₫`;

const hasAny = (norm, keywords) => keywords.some((kw) => norm.includes(kw));

const DEFAULT_SUGGESTIONS = [
  'Ở đây có những sản phẩm gì?',
  'Mã ưu đãi hôm nay',
  'Phí giao hàng & thanh toán',
  'Hợp đồng điện tử',
  'Bảo mật hệ thống',
  'Cách đo size nhẫn'
];

const formatProductLines = (products = []) =>
  products
    .map((p, i) => {
      const mat = p.materialName || p.material || '';
      const sizes = Array.isArray(p.availableSizes) && p.availableSizes.length
        ? ` • Size: ${p.availableSizes.slice(0, 4).join(', ')}`
        : '';
      return `${i + 1}. **${p.name}** — **${formatVnd(p.price)}**${mat ? ` (${mat})` : ''}${sizes}`;
    })
    .join('\n');

exports.handleChat = async (req, res) => {
  try {
    const rawMessage = typeof req.body?.message === 'string' ? req.body.message.trim() : '';
    if (!rawMessage) {
      return res.status(400).json({ reply: 'Vui lòng nhập nội dung câu hỏi để Velmora hỗ trợ ạ.' });
    }
    if (rawMessage.length > 500) {
      return res.status(400).json({ reply: 'Tin nhắn hơi dài (tối đa 500 ký tự). Anh/chị rút gọn câu hỏi giúp Velmora nhé!' });
    }

    const norm = normalizeText(rawMessage);

    // 1. Chào hỏi / Cảm ơn
    if (/^(xin chao|chao|hello|hi|hey|alo|chao shop|chao ban)\b/.test(norm) && norm.split(' ').length <= 4) {
      return res.json({
        reply:
          'Dạ, **VELMORA Jewelry House** xin chào anh/chị! ✨\nEm có thể giúp anh/chị tra cứu **sản phẩm & giá thực tế**, **mã ưu đãi đang chạy**, **đo size nhẫn**, **chính sách giao hàng – bảo hành**, **hợp đồng điện tử** hoặc **thông tin bảo mật hệ thống**. Anh/chị đang quan tâm nội dung nào ạ?',
        suggestions: DEFAULT_SUGGESTIONS
      });
    }

    if (hasAny(norm, ['cam on', 'thank', 'tks', 'ok shop', 'oke shop', 'tam biet', 'bye'])) {
      return res.json({
        reply: 'Dạ không có chi ạ! Chúc anh/chị có trải nghiệm mua sắm thật tuyệt vời cùng **VELMORA Jewelry**. Nếu cần tư vấn trực tiếp với nhân viên, anh/chị có thể vào mục **Tin nhắn** trên thanh menu nhé! ✨',
        suggestions: ['Ở đây có những sản phẩm gì?', 'Mã ưu đãi hôm nay', 'Liên hệ cửa hàng']
      });
    }

    // 2. Bảo mật hệ thống / An toàn / CAPTCHA / 2FA
    if (hasAny(norm, ['bao mat', 'an toan', 'captcha', '2fa', 'hack', 'chong tan cong', 'ma hoa', 'mat khau', 'token', 'jwt'])) {
      return res.json({
        reply:
          'Website **VELMORA** áp dụng cơ chế bảo mật nhiều lớp tại máy chủ:\n' +
          '• **Xác thực đăng nhập:** Bắt buộc nhập **CAPTCHA ảnh PNG 5 ký tự** gắn phiên trình duyệt ngay từ lần đầu, tự khóa tạm **15 phút** nếu sai 5 lần liên tiếp, hỗ trợ **2FA Authenticator** cho quản trị viên.\n' +
          '• **Mật khẩu an toàn:** Tối thiểu **12 ký tự** (hoa, thường, số, ký tự đặc biệt, chặn mật khẩu phổ biến), mã hóa một chiều **Bcrypt**.\n' +
          '• **Thanh toán & Hợp đồng:** Xác minh chữ ký số **HMAC-SHA256** từ cổng PayOS (không tin dữ liệu trình duyệt); Hợp đồng điện tử ký bằng **OTP Email** và niêm phong chống chỉnh sửa **SHA-256 + HMAC**.\n' +
          '• **Phòng vệ mã nguồn:** Lọc chống **NoSQL Injection**, **XSS**, **CSRF**, phân quyền **RBAC**, chống xem trộm dữ liệu (**IDOR**) và giới hạn tần suất chống spam/Bot.',
        suggestions: ['Hợp đồng điện tử', 'Phí giao hàng & thanh toán', 'Ở đây có những sản phẩm gì?']
      });
    }

    // 3. Hợp đồng điện tử (E-Contract)
    if (hasAny(norm, ['hop dong', 'e contract', 'econtract', 'ky dien tu', 'ky otp', 'phu luc', 'toan ven'])) {
      return res.json({
        reply:
          '**Hệ thống Hợp đồng mua bán trang sức điện tử (VELMORA E-Contract)** hoạt động như sau:\n' +
          '• **Tự động khởi tạo:** Hợp đồng chỉ được tự động lập cho tài khoản đã đăng nhập **ngay sau khi đơn hàng thanh toán thành công (Đã thanh toán)**.\n' +
          '• **Xác nhận 2 phía:** Khách hàng xem tại mục **Hợp đồng điện tử** (/contracts), nhập **mã OTP 6 số gửi về Gmail** để xác nhận (hoặc từ chối nếu cần sửa thông tin) → đại diện **VELMORA** kiểm tra và ký niêm phong.\n' +
          '• **Toàn vẹn & Lưu trữ:** Khóa bất biến sau khi hoàn tất (chỉ cho lập **Phụ lục**), gửi Email biên nhận kèm mã băm **SHA-256**, hỗ trợ **Tải PDF tiếng Việt** và bấm **Kiểm tra toàn vẹn** bất cứ lúc nào.',
        suggestions: ['Bảo mật hệ thống', 'Chính sách bảo hành', 'Phí giao hàng & thanh toán']
      });
    }

    // 4. Khuyến mãi / Mã giảm giá / Voucher (truy vấn LIVE từ MongoDB)
    if (hasAny(norm, ['khuyen mai', 'uu dai', 'voucher', 'ma giam', 'giam gia', 'coupon', 'sale', 'nhan ma'])) {
      const now = new Date();
      const promos = await Promotion.find({ isActive: true, isVisible: true }).sort({ createdAt: -1 }).lean();
      const activePromos = promos.filter((p) => {
        if (p.startDate && now < new Date(p.startDate)) return false;
        if (p.endDate && now > new Date(p.endDate)) return false;
        if (p.usageLimit && (p.usedCount || 0) >= p.usageLimit) return false;
        return true;
      });

      if (activePromos.length === 0) {
        return res.json({
          reply:
            'Hiện tại chưa có mã ưu đãi công khai nào đang diễn ra ạ. Anh/chị hãy đăng nhập và bật chuông thông báo để nhận ngay tin ưu đãi mới nhất từ **VELMORA** nhé!',
          suggestions: ['Ở đây có những sản phẩm gì?', 'Phí giao hàng & thanh toán']
        });
      }

      const promoLines = activePromos.slice(0, 5).map((p, i) => {
        const minStr = p.minOrderAmount ? ` • Đơn từ ${formatVnd(p.minOrderAmount)}` : '';
        const expStr = p.endDate ? ` • HSD: ${new Date(p.endDate).toLocaleDateString('vi-VN')}` : '';
        return `${i + 1}. Mã **${p.code}** (${p.name}) — Giảm **${p.discount}%**${minStr}${expStr}`;
      }).join('\n');

      return res.json({
        reply:
          `Hiện tại **VELMORA** đang có **${activePromos.length} mã ưu đãi** khả dụng:\n${promoLines}\n\nAnh/chị bấm biểu tượng **Vé ưu đãi** trên thanh trên cùng để **Lưu mã** và áp dụng trực tiếp khi thanh toán nhé!`,
        suggestions: ['Ở đây có những sản phẩm gì?', 'Phí giao hàng & thanh toán', 'Chính sách bảo hành']
      });
    }

    // 5. Cách đo size nhẫn
    if (hasAny(norm, ['size', 'do tay', 'do ngon', 'kich co', 'kich thuoc', 'vua ngon'])) {
      return res.json({
        reply:
          '**Hướng dẫn đo size nhẫn chuẩn tại nhà:**\n' +
          '1. Dùng sợi chỉ hoặc mảnh giấy nhỏ quấn sát quanh gốc ngón tay đeo nhẫn.\n' +
          '2. Đánh dấu điểm giao nhau và đo chiều dài (chu vi tính bằng mm).\n' +
          '3. Đối chiếu bảng size phổ biến của VELMORA:\n' +
          '   • **Size 5:** Chu vi ~49mm\n' +
          '   • **Size 6:** Chu vi ~51mm\n' +
          '   • **Size 7:** Chu vi ~53mm\n' +
          '   • **Size 8:** Chu vi ~55mm\n' +
          'Nếu còn phân vân giữa 2 size, anh/chị nên chọn size lớn hơn một chút hoặc nhắn trực tiếp cho nhân viên ở mục **Tin nhắn** để được tư vấn kỹ hơn ạ!',
        suggestions: ['Tìm nhẫn tại VELMORA', 'Chính sách bảo hành', 'Mã ưu đãi hôm nay']
      });
    }

    // 6. Giao hàng & Thanh toán
    if (hasAny(norm, ['giao hang', 'van chuyen', 'ship', 'thanh toan', 'payos', 'vietqr', 'chuyen khoan', 'cod', 'phi ship', 'nhan hang', 'dat hang'])) {
      return res.json({
        reply:
          '**Chính sách Vận chuyển & Thanh toán tại VELMORA:**\n' +
          '• **Miễn phí vận chuyển:** Áp dụng tự động cho đơn hàng từ **200.000₫** trở lên.\n' +
          '• **Giao tiêu chuẩn (3–5 ngày):** 30.000₫ • **Giao nhanh (1–2 ngày):** 60.000₫.\n' +
          '• **Thanh toán trực tuyến:** Quét mã **PayOS (VietQR)** xác minh tự động bằng chữ ký số an toàn; thời hạn hoàn tất thanh toán là **60 phút (1 tiếng)** trước khi đơn tự hủy và hoàn kho.\n' +
          '• Sau khi thanh toán thành công, hệ thống tự động lập **Hợp đồng điện tử** kèm thông báo đơn hàng qua Chat & Email.',
        suggestions: ['Hợp đồng điện tử', 'Mã ưu đãi hôm nay', 'Chính sách bảo hành']
      });
    }

    // 7. Bảo hành & Đổi trả
    if (hasAny(norm, ['bao hanh', 'doi tra', 'hoan tien', 'danh bong', 'lam sach', 'xin mau', 'hu hong'])) {
      return res.json({
        reply:
          '**Chính sách Bảo hành & Đổi trả VELMORA:**\n' +
          '• **Làm sạch & đánh bóng:** Miễn phí **trọn đời** tại hệ thống VELMORA.\n' +
          '• **Bảo hành lỗi kỹ thuật & nước xi:** **06 tháng** với dòng **Vàng / Kim cương / Bạch kim**, và **03 tháng** với dòng **Bạc**.\n' +
          '• **Hoàn tiền khi hủy đơn đã thanh toán:** Tự động hoàn tiền về số dư ví tài khoản (và lập phụ lục thanh lý nếu đã ký hợp đồng).\n' +
          '• Điều khoản bảo hành được ghi rõ trực tiếp trên cả **Hóa đơn** và **Hợp đồng điện tử** của từng đơn hàng.',
        suggestions: ['Hợp đồng điện tử', 'Ở đây có những sản phẩm gì?', 'Liên hệ cửa hàng']
      });
    }

    // 8. Liên hệ / Địa chỉ / Hotline / Nhân viên tư vấn
    if (hasAny(norm, ['lien he', 'dia chi', 'hotline', 'so dien thoai', 'sdt', 'cua hang o dau', 'gio mo cua', 'nhan vien', 'tu van truc tiep'])) {
      const shop = await ShopSetting.findOne().lean().catch(() => null);
      const phone = shop?.phone || '1900 520 131';
      const email = shop?.email || 'contact@velmora.com';
      const address = shop?.address || '123 Đường Đồng Khởi, Quận 1, TP. Hồ Chí Minh';
      const hours = shop?.workingHours || '08:00 – 22:00 hàng ngày';

      return res.json({
        reply:
          '**Thông tin liên hệ VELMORA Jewelry House:**\n' +
          `• **Địa chỉ:** ${address}\n` +
          `• **Hotline:** ${phone}\n` +
          `• **Email:** ${email}\n` +
          `• **Giờ làm việc:** ${hours}\n` +
          '• Để trò chuyện trực tiếp 2 chiều với nhân viên cửa hàng (kèm gửi thẻ sản phẩm), anh/chị đăng nhập và bấm biểu tượng **Tin nhắn** (/messages) hoặc gửi form tại trang **Liên Hệ** (/contact) nhé!',
        suggestions: ['Ở đây có những sản phẩm gì?', 'Mã ưu đãi hôm nay', 'Chính sách bảo hành']
      });
    }

    // 9. Hỏi tổng quan cửa hàng ("ở đây có những gì", "bán gì", "có sản phẩm nào", "gợi ý sản phẩm", "nổi bật")
    if (
      hasAny(norm, [
        'co nhung gi', 'co nhuunxg', 'co gi', 'co j', 'nhung j', 'ban gi', 'ban j', 'ban nhung gi', 'san pham nao',
        'san pham gi', 'san pham noi bat', 'goi y san pham', 'danh muc', 'menu', 'cua hang co gi', 'tat ca san pham',
        're nhat', 'dat nhat', 'gia tot', 'gia bao nhieu'
      ])
    ) {
      const [categories, totalProducts, materials] = await Promise.all([
        Category.find().lean(),
        Product.countDocuments(),
        Material.find().lean()
      ]);

      const sortObj = hasAny(norm, ['re nhat', 'gia tot', 'thap nhat'])
        ? { price: 1 }
        : hasAny(norm, ['dat nhat', 'cao cap nhat', 'cao nhat'])
        ? { price: -1 }
        : { rating: -1, createdAt: -1 };

      const sampleProducts = await Product.find({ stockQuantity: { $gt: 0 } })
        .sort(sortObj)
        .limit(4)
        .lean();

      const catList = categories.map((c) => c.name).filter(Boolean).join(', ');
      const matList = materials.map((m) => m.name).filter(Boolean).join(', ');
      const titleNote = hasAny(norm, ['re nhat', 'gia tot', 'thap nhat'])
        ? 'Các mẫu có **giá tốt nhất** hiện có:'
        : hasAny(norm, ['dat nhat', 'cao cap nhat', 'cao nhat'])
        ? 'Các mẫu **cao cấp nhất** hiện có:'
        : 'Một số sản phẩm **nổi bật** đang sẵn hàng:';

      return res.json({
        reply:
          `**VELMORA Jewelry House** hiện có **${totalProducts} sản phẩm trang sức cao cấp**` +
          (catList ? ` thuộc các danh mục: **${catList}**` : '') +
          (matList ? ` (chất liệu: ${matList})` : '') +
          `.\n\n${titleNote}\n${formatProductLines(sampleProducts)}\n\nAnh/chị vào mục **Sản Phẩm** (/products) để lọc theo danh mục, chất liệu và khoảng giá nhé!`,
        suggestions: ['Tìm nhẫn', 'Tìm dây chuyền', 'Mã ưu đãi hôm nay', 'Cách đo size nhẫn']
      });
    }

    // 10. Tìm kiếm sản phẩm theo danh mục / chất liệu / từ khóa thật trong MongoDB
    const categoryKeywords = [
      { keys: ['bong tai', 'khuyen tai', 'earring'], label: 'Bông tai', rx: /(?:bông tai|khuyên tai|\bearrings?\b|\bstuds?\b)/i },
      { keys: ['day chuyen', 'vong co', 'necklace', 'pendant'], label: 'Dây chuyền', rx: /(?:dây chuyền|vòng cổ|\bnecklaces?\b|\bpendants?\b)/i },
      { keys: ['lac tay', 'vong tay', 'bracelet', 'bangle'], label: 'Lắc tay / Vòng tay', rx: /(?:lắc tay|vòng tay|\bbracelets?\b|\bbangles?\b)/i },
      { keys: ['nhan', 'ring'], label: 'Nhẫn', rx: /(?:nhẫn|\brings?\b)/i }
    ];
    const matchedCat = categoryKeywords.find((c) => hasAny(norm, c.keys));

    const materialKeywords = [
      { keys: ['vang', 'gold'], label: 'Vàng', rx: /vàng|gold/i },
      { keys: ['bac', 'silver', 's925'], label: 'Bạc', rx: /bạc|silver/i },
      { keys: ['kim cuong', 'diamond'], label: 'Kim cương', rx: /kim cương|diamond/i },
      { keys: ['ngoc trai', 'pearl'], label: 'Ngọc trai', rx: /ngọc trai|pearl/i },
      { keys: ['bach kim', 'platinum'], label: 'Bạch kim', rx: /bạch kim|platinum/i }
    ];
    const matchedMat = materialKeywords.find((m) => hasAny(norm, m.keys));

    if (matchedCat || matchedMat || hasAny(norm, ['chat lieu', 'tim ', 'mua ', 'xem ', 'gia '])) {
      const query = {};
      if (matchedCat) {
        query.$or = [
          { name: matchedCat.rx },
          { categoryName: matchedCat.rx },
          { category: matchedCat.rx }
        ];
      }
      if (matchedMat) {
        const matClause = [
          { materialName: matchedMat.rx },
          { material: matchedMat.rx },
          { name: matchedMat.rx }
        ];
        if (query.$or) {
          query.$and = [{ $or: query.$or }, { $or: matClause }];
          delete query.$or;
        } else {
          query.$or = matClause;
        }
      }

      // Lọc thêm theo giá nếu người dùng hỏi "dưới 200k" / "dưới 300000"
      let limitPrice = 0;
      const underMatch = norm.match(/(?:duoi|<=|nho hon)\s*(\d+)\s*(k|nghin|ngan|tr|trieu|d|dong)?/);
      if (underMatch) {
        limitPrice = Number(underMatch[1]);
        const unit = underMatch[2] || '';
        if (unit === 'k' || unit.startsWith('ngh') || unit.startsWith('nga')) limitPrice *= 1000;
        else if (unit.startsWith('tr')) limitPrice *= 1000000;
        else if (limitPrice < 1000) limitPrice *= 1000;
        if (limitPrice > 0) query.price = { $lte: limitPrice };
      }

      const found = await Product.find(query).sort({ rating: -1, price: 1 }).limit(5).lean();
      if (found.length > 0) {
        const desc = [matchedCat?.label, matchedMat?.label].filter(Boolean).join(' chất liệu ');
        const priceDesc = limitPrice > 0 ? ` dưới ${formatVnd(limitPrice)}` : '';
        return res.json({
          reply:
            `Em tìm thấy **${found.length} mẫu ${desc || 'trang sức'}${priceDesc}** phù hợp tại **VELMORA**:\n` +
            `${formatProductLines(found)}\n\nAnh/chị có thể bấm vào mục **Sản Phẩm** để xem ảnh chi tiết, đánh giá khách hàng và đặt mua ngay ạ!`,
          suggestions: ['Cách đo size nhẫn', 'Mã ưu đãi hôm nay', 'Phí giao hàng & thanh toán']
        });
      }

      if (limitPrice > 0 && (matchedCat || matchedMat)) {
        const relaxedQuery = { ...query };
        delete relaxedQuery.price;
        const nearest = await Product.find(relaxedQuery).sort({ price: 1 }).limit(3).lean();
        const desc = [matchedCat?.label, matchedMat?.label].filter(Boolean).join(' chất liệu ');
        if (nearest.length > 0) {
          return res.json({
            reply:
              `Hiện tại VELMORA chưa có mẫu **${desc}** giá dưới **${formatVnd(limitPrice)}** ạ. Dưới đây là các mẫu **${desc}** có mức giá tốt nhất hiện có:\n` +
              `${formatProductLines(nearest)}`,
            suggestions: ['Mã ưu đãi hôm nay', 'Ở đây có những sản phẩm gì?', 'Phí giao hàng & thanh toán']
          });
        }
      }
    }

    // 11. Thử tìm theo tên sản phẩm trực tiếp trong MongoDB trước khi fallback
    const words = norm.split(' ').filter((w) => w.length >= 3 && !['ban', 'cho', 'hoi', 'velmora', 'cua', 'hang', 'nay', 'nao', 'duoc', 'khong', 'nhung'].includes(w));
    if (words.length > 0) {
      const rx = new RegExp(words.slice(0, 3).map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|'), 'i');
      const byKeyword = await Product.find({ $or: [{ name: rx }, { sku: rx }, { description: rx }] })
        .limit(4)
        .lean();
      if (byKeyword.length > 0) {
        return res.json({
          reply:
            `Em tìm thấy một số sản phẩm liên quan đến **"${rawMessage}"**:\n` +
            `${formatProductLines(byKeyword)}\n\nAnh/chị muốn xem thêm thông tin chi tiết hay ưu đãi cho sản phẩm này không ạ?`,
          suggestions: ['Mã ưu đãi hôm nay', 'Phí giao hàng & thanh toán', 'Chính sách bảo hành']
        });
      }
    }

    // 12. Fallback hữu ích, tự nhiên (không lặp lại 1 câu chào cứng nhắc)
    return res.json({
      reply:
        `Em chưa hiểu rõ ý **"${rawMessage}"** lắm ạ 😅. Anh/chị có thể bấm nhanh một trong các chủ đề gợi ý bên dưới, hoặc hỏi em về:\n` +
        '• **Sản phẩm & giá** (VD: "Ở đây có những sản phẩm gì?", "Tìm nhẫn bạc dưới 300k")\n' +
        '• **Mã ưu đãi** đang áp dụng hôm nay\n' +
        '• **Thanh toán PayOS, phí giao hàng & Hợp đồng điện tử**\n' +
        '• **Bảo mật hệ thống, bảo hành & cách đo size nhẫn**\n' +
        'Hoặc nhắn trực tiếp cho nhân viên cửa hàng tại mục **Tin nhắn** (/messages) nhé!',
      suggestions: DEFAULT_SUGGESTIONS
    });
  } catch (err) {
    console.error('[AI Chatbot Error]:', err);
    return res.status(500).json({ reply: 'Xin lỗi anh/chị, trợ lý ảo đang bận trong giây lát. Vui lòng thử lại sau nhé!' });
  }
};
