const crypto = require('crypto');
const bcrypt = require('bcryptjs');

// Chính sách mật khẩu hệ thống
const ADMIN_PASSWORD_MAX_AGE_DAYS = 30;
const MAX_PASSWORD_HISTORY = 5;

// Regex mật khẩu chuẩn cho người dùng (đăng ký & đăng nhập):
// - Không chứa khoảng trắng (\S)
// - Tối thiểu 8 ký tự
// - Không lặp 1 ký tự liên tiếp >= 4 lần (VD: aaaa, 1111)
// - Bắt buộc có chữ thường, chữ hoa, chữ số và ký tự đặc biệt
const USER_PASSWORD_REGEX = /^(?!.*(.)\1{3})(?=.*[a-z])(?=.*[A-Z])(?=.*\d)(?=.*[^A-Za-z0-9\s])\S{8,}$/;

// Regex mật khẩu chuẩn mạnh cho quản trị viên (Admin):
// - Tối thiểu 12 ký tự + đầy đủ chữ hoa, chữ thường, số, ký tự đặc biệt, không khoảng trắng, không lặp >= 4 ký tự
const ADMIN_PASSWORD_REGEX = /^(?!.*(.)\1{3})(?=.*[a-z])(?=.*[A-Z])(?=.*\d)(?=.*[^A-Za-z0-9\s])\S{12,}$/;

// Chặn các chuỗi quá đơn giản / dễ đoán phổ biến
const SIMPLE_PATTERN_REGEX = /(?:0123|1234|2345|3456|4567|5678|6789|9876|8765|7654|6543|5432|4321|3210|abcd|bcde|cdef|qwert|asdfg|zxcvb|password|iloveyou)/i;

// Danh sách mật khẩu phổ biến / bị rò rỉ đã biết (case-insensitive)
const COMMON_LEAKED_PASSWORDS = new Set([
  'password@123',
  'p@ssw0rd1234',
  'p@ssword1234',
  'p@ssw0rd!2024',
  'p@ssw0rd!2025',
  'p@ssw0rd!2026',
  'welcome@2024!',
  'welcome@2025!',
  'welcome@2026!',
  'admin@123456',
  'admin@123456!',
  'administrator@1',
  'qwertyuiop@1',
  'qwerty@12345',
  'iloveyou@123',
  '123456789@aa',
  'aa123456789@',
  'letmein@2025!',
  'changeme@123!',
  'velmora@1234',
  'velmora@2025',
  'velmora@2026'
]);

const LEET_MAP = {
  '0': 'o',
  '1': 'i',
  '3': 'e',
  '4': 'a',
  '5': 's',
  '7': 't',
  '@': 'a',
  '$': 's',
  '!': 'i'
};

const getHmacKey = () => process.env.JWT_SECRET || 'velmora-password-fingerprint-key';

const hmacDigest = (val) =>
  crypto.createHmac('sha256', getHmacKey()).update(String(val)).digest('hex').slice(0, 32);

const normalizeLeetspeak = (str) =>
  String(str || '')
    .toLowerCase()
    .replace(/[013457@$!]/g, (ch) => LEET_MAP[ch] || ch);

const extractRawAlphaCore = (str) => String(str || '').toLowerCase().replace(/[^a-z]/g, '');
const extractLeetAlphaCore = (str) => normalizeLeetspeak(str).replace(/[^a-z]/g, '');

const validatePasswordByRules = (password, minLength, regex, label) => {
  if (typeof password !== 'string' || !password) {
    return { valid: false, message: 'Vui lòng nhập mật khẩu.' };
  }
  if (/\s/.test(password)) {
    return { valid: false, message: `${label} không được chứa khoảng trắng.` };
  }
  if (password.length < minLength) {
    return { valid: false, message: `${label} phải có ít nhất ${minLength} ký tự.` };
  }
  if (!/[a-z]/.test(password)) {
    return { valid: false, message: `${label} phải chứa ít nhất 1 chữ cái thường (a-z).` };
  }
  if (!/[A-Z]/.test(password)) {
    return { valid: false, message: `${label} phải chứa ít nhất 1 chữ cái in hoa (A-Z).` };
  }
  if (!/\d/.test(password)) {
    return { valid: false, message: `${label} phải chứa ít nhất 1 chữ số (0-9).` };
  }
  if (!/[^A-Za-z0-9\s]/.test(password)) {
    return { valid: false, message: `${label} phải chứa ít nhất 1 ký tự đặc biệt (VD: @, #, $, !, ...).` };
  }
  if (/(.)\1{3}/.test(password)) {
    return { valid: false, message: `${label} quá đơn giản: không được lặp cùng một ký tự liên tiếp 4 lần trở lên.` };
  }
  if (SIMPLE_PATTERN_REGEX.test(password)) {
    return {
      valid: false,
      message: `${label} quá đơn giản: không được chứa chuỗi dễ đoán như 1234, abcd, qwerty, password...`
    };
  }
  if (COMMON_LEAKED_PASSWORDS.has(password.toLowerCase())) {
    return {
      valid: false,
      message: `${label} nằm trong danh sách mật khẩu phổ biến/đã bị rò rỉ. Vui lòng chọn mật khẩu khác an toàn hơn.`
    };
  }
  if (!regex.test(password)) {
    return {
      valid: false,
      message: `${label} chưa đạt chuẩn an toàn (tối thiểu ${minLength} ký tự, gồm chữ hoa, chữ thường, số và ký tự đặc biệt).`
    };
  }
  return { valid: true, message: '' };
};

// Kiểm tra mật khẩu khi đăng nhập (tối thiểu 8 ký tự để tương thích tài khoản cũ nhưng vẫn chặn mật khẩu yếu/đơn giản)
const validateUserPassword = (password) =>
  validatePasswordByRules(password, 8, USER_PASSWORD_REGEX, 'Mật khẩu');

// Chính sách mật khẩu thống nhất cho đăng ký mới, đổi mật khẩu và đặt lại mật khẩu (tối thiểu 12 ký tự)
const validateNewPassword = (password, label = 'Mật khẩu') =>
  validatePasswordByRules(password, 12, ADMIN_PASSWORD_REGEX, label);

const validateAdminPassword = (password) =>
  validatePasswordByRules(password, 12, ADMIN_PASSWORD_REGEX, 'Mật khẩu quản trị');

// Tính khoảng cách Levenshtein
const levenshteinDistance = (a, b) => {
  const m = a.length;
  const n = b.length;
  if (m === 0) return n;
  if (n === 0) return m;
  const dp = Array.from({ length: m + 1 }, () => new Array(n + 1).fill(0));
  for (let i = 0; i <= m; i++) dp[i][0] = i;
  for (let j = 0; j <= n; j++) dp[0][j] = j;
  for (let i = 1; i <= m; i++) {
    for (let j = 1; j <= n; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      dp[i][j] = Math.min(dp[i - 1][j] + 1, dp[i][j - 1] + 1, dp[i - 1][j - 1] + cost);
    }
  }
  return dp[m][n];
};

// Tính độ dài chuỗi con chung liên tiếp dài nhất (Longest Common Substring)
const longestCommonSubstringLen = (a, b) => {
  let maxLen = 0;
  const dp = new Array(b.length + 1).fill(0);
  for (let i = 1; i <= a.length; i++) {
    for (let j = b.length; j >= 1; j--) {
      if (a[i - 1] === b[j - 1]) {
        dp[j] = dp[j - 1] + 1;
        if (dp[j] > maxLen) maxLen = dp[j];
      } else {
        dp[j] = 0;
      }
    }
  }
  return maxLen;
};

// Kiểm tra mật khẩu mới có trùng hoặc quá sát với mật khẩu cũ không
const checkPasswordSimilarity = (oldPassword, newPassword) => {
  const oldStr = String(oldPassword || '');
  const newStr = String(newPassword || '');
  if (!oldStr || !newStr) return { tooSimilar: false, reason: '' };

  const oldLower = oldStr.toLowerCase();
  const newLower = newStr.toLowerCase();

  if (oldStr === newStr || oldLower === newLower) {
    return { tooSimilar: true, reason: 'Mật khẩu mới không được trùng với mật khẩu cũ.' };
  }

  if (newLower === oldLower.split('').reverse().join('')) {
    return { tooSimilar: true, reason: 'Mật khẩu mới không được là bản đảo ngược của mật khẩu cũ.' };
  }

  if (oldLower.length >= 4 && (newLower.includes(oldLower) || oldLower.includes(newLower))) {
    return {
      tooSimilar: true,
      reason: 'Mật khẩu mới quá sát mật khẩu cũ (chứa trực tiếp mật khẩu cũ).'
    };
  }

  const oldRawCore = extractRawAlphaCore(oldStr);
  const newRawCore = extractRawAlphaCore(newStr);
  if (
    oldRawCore.length >= 4 &&
    newRawCore.length >= 4 &&
    (oldRawCore === newRawCore || newRawCore.includes(oldRawCore) || oldRawCore.includes(newRawCore))
  ) {
    return {
      tooSimilar: true,
      reason: 'Mật khẩu mới quá sát mật khẩu cũ (trùng phần gốc chữ cái, không chỉ thay đổi số hoặc ký tự đặc biệt).'
    };
  }

  const oldLeetCore = extractLeetAlphaCore(oldStr);
  const newLeetCore = extractLeetAlphaCore(newStr);
  if (
    oldLeetCore.length >= 4 &&
    newLeetCore.length >= 4 &&
    (oldLeetCore === newLeetCore || newLeetCore.includes(oldLeetCore) || oldLeetCore.includes(newLeetCore))
  ) {
    return {
      tooSimilar: true,
      reason: 'Mật khẩu mới quá sát mật khẩu cũ (tương đồng sau khi quy đổi ký tự thay thế).'
    };
  }

  const dist = levenshteinDistance(oldLower, newLower);
  const maxLen = Math.max(oldLower.length, newLower.length);
  const similarity = maxLen > 0 ? 1 - dist / maxLen : 0;
  if (dist <= 3 || similarity >= 0.55) {
    return {
      tooSimilar: true,
      reason: 'Mật khẩu mới quá sát mật khẩu cũ (độ khác biệt ký tự quá ít, cần thay đổi khác biệt rõ rệt).'
    };
  }

  const lcs = longestCommonSubstringLen(oldLower, newLower);
  const minLen = Math.min(oldLower.length, newLower.length);
  if (lcs >= 5 && minLen > 0 && lcs / minLen >= 0.4) {
    return {
      tooSimilar: true,
      reason: 'Mật khẩu mới quá sát mật khẩu cũ (có đoạn ký tự trùng lặp quá dài).'
    };
  }

  return { tooSimilar: false, reason: '' };
};

// Tạo dấu vân tay một chiều (KHÔNG lưu plaintext) để đối chiếu lịch sử 5 mật khẩu gần nhất
const buildTrigramHashes = (plain) => {
  const norm = normalizeLeetspeak(plain);
  const set = new Set();
  for (let i = 0; i <= norm.length - 3; i++) {
    set.add(hmacDigest(norm.slice(i, i + 3)));
  }
  return Array.from(set);
};

const buildPasswordHistoryEntry = async (plainPassword, existingHash = null) => {
  const hash =
    existingHash && String(existingHash).startsWith('$2')
      ? existingHash
      : await bcrypt.hash(String(plainPassword), 10);
  const rawCore = extractRawAlphaCore(plainPassword);
  return {
    hash,
    coreHash: rawCore.length >= 4 ? hmacDigest(rawCore) : null,
    trigrams: buildTrigramHashes(plainPassword),
    changedAt: new Date()
  };
};

const checkAgainstPasswordHistory = async (newPassword, history = []) => {
  if (!Array.isArray(history) || history.length === 0) {
    return { tooSimilar: false, reason: '' };
  }

  const newRawCore = extractRawAlphaCore(newPassword);
  const newCoreHash = newRawCore.length >= 4 ? hmacDigest(newRawCore) : null;
  const newTrigrams = new Set(buildTrigramHashes(newPassword));

  for (const entry of history) {
    if (!entry) continue;
    if (entry.hash && String(entry.hash).startsWith('$2')) {
      const same = await bcrypt.compare(newPassword, entry.hash).catch(() => false);
      if (same) {
        return {
          tooSimilar: true,
          reason: 'Mật khẩu mới trùng với một mật khẩu cũ đã sử dụng trước đây.'
        };
      }
    }
    if (entry.coreHash && newCoreHash && entry.coreHash === newCoreHash) {
      return {
        tooSimilar: true,
        reason: 'Mật khẩu mới quá sát với một mật khẩu cũ đã dùng gần đây (trùng phần gốc).'
      };
    }
    if (Array.isArray(entry.trigrams) && entry.trigrams.length >= 3 && newTrigrams.size >= 3) {
      let overlap = 0;
      for (const tg of entry.trigrams) {
        if (newTrigrams.has(tg)) overlap++;
      }
      const denom = Math.min(entry.trigrams.length, newTrigrams.size);
      if (denom > 0 && overlap / denom >= 0.5) {
        return {
          tooSimilar: true,
          reason: 'Mật khẩu mới có mức độ tương đồng quá cao với một mật khẩu cũ gần đây.'
        };
      }
    }
  }

  return { tooSimilar: false, reason: '' };
};

// Tính trạng thái hết hạn mật khẩu Admin (chu kỳ 30 ngày)
const getAdminPasswordRotationStatus = (user) => {
  const isAdmin = Boolean(user && String(user.role || '').toLowerCase() === 'admin');
  const referenceDate = user?.passwordUpdatedAt || user?.createdAt || null;
  if (!isAdmin) {
    return {
      isAdmin: false,
      maxAgeDays: ADMIN_PASSWORD_MAX_AGE_DAYS,
      passwordAgeDays: null,
      daysRemaining: null,
      expired: false,
      lastChangedAt: referenceDate
    };
  }
  if (!referenceDate) {
    return {
      isAdmin: true,
      maxAgeDays: ADMIN_PASSWORD_MAX_AGE_DAYS,
      passwordAgeDays: ADMIN_PASSWORD_MAX_AGE_DAYS,
      daysRemaining: 0,
      expired: true,
      lastChangedAt: null
    };
  }
  const diffMs = Date.now() - new Date(referenceDate).getTime();
  const passwordAgeDays = Math.max(0, Math.floor(diffMs / (24 * 3600 * 1000)));
  const expired = passwordAgeDays >= ADMIN_PASSWORD_MAX_AGE_DAYS;
  const daysRemaining = Math.max(0, ADMIN_PASSWORD_MAX_AGE_DAYS - passwordAgeDays);
  return {
    isAdmin: true,
    maxAgeDays: ADMIN_PASSWORD_MAX_AGE_DAYS,
    passwordAgeDays,
    daysRemaining,
    expired,
    lastChangedAt: referenceDate
  };
};

// Tạo mật khẩu tạm thời đạt chuẩn mạnh (không chứa chuỗi đơn giản)
const generateSecureTempPassword = (isAdmin = false) => {
  const upper = 'ABCDEFGHJKLMNPQRSTUVWXYZ';
  const lower = 'abcdefghijkmnopqrstuvwxyz';
  const digits = '23456789';
  const specials = '@#$%&*!';
  const all = upper + lower + digits + specials;
  const targetLen = isAdmin ? 14 : 11;

  for (let attempt = 0; attempt < 20; attempt++) {
    const chars = [
      upper[crypto.randomInt(upper.length)],
      lower[crypto.randomInt(lower.length)],
      digits[crypto.randomInt(digits.length)],
      specials[crypto.randomInt(specials.length)]
    ];
    while (chars.length < targetLen) {
      chars.push(all[crypto.randomInt(all.length)]);
    }
    // Fisher-Yates shuffle
    for (let i = chars.length - 1; i > 0; i--) {
      const j = crypto.randomInt(i + 1);
      [chars[i], chars[j]] = [chars[j], chars[i]];
    }
    const candidate = chars.join('');
    const check = isAdmin ? validateAdminPassword(candidate) : validateUserPassword(candidate);
    if (check.valid) return candidate;
  }
  return isAdmin ? 'Vlm#8K2mP9q@4X' : 'Vlm#8K2mP9@';
};

module.exports = {
  ADMIN_PASSWORD_MAX_AGE_DAYS,
  MAX_PASSWORD_HISTORY,
  USER_PASSWORD_REGEX,
  ADMIN_PASSWORD_REGEX,
  SIMPLE_PATTERN_REGEX,
  COMMON_LEAKED_PASSWORDS,
  validateUserPassword,
  validateNewPassword,
  validateAdminPassword,
  checkPasswordSimilarity,
  buildPasswordHistoryEntry,
  checkAgainstPasswordHistory,
  getAdminPasswordRotationStatus,
  generateSecureTempPassword
};
