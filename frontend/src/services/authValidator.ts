// Regex mật khẩu chuẩn cho người dùng (Đăng ký & Đăng nhập):
// Tối thiểu 8 ký tự, không khoảng trắng, không lặp 4 ký tự liên tiếp, có chữ hoa, chữ thường, số và ký tự đặc biệt
export const USER_PASSWORD_REGEX =
  /^(?!.*(.)\1{3})(?=.*[a-z])(?=.*[A-Z])(?=.*\d)(?=.*[^A-Za-z0-9\s])\S{8,}$/;

// Regex mật khẩu chuẩn mạnh cho quản trị viên (Admin): tối thiểu 12 ký tự
export const ADMIN_PASSWORD_REGEX =
  /^(?!.*(.)\1{3})(?=.*[a-z])(?=.*[A-Z])(?=.*\d)(?=.*[^A-Za-z0-9\s])\S{12,}$/;

// Chặn các chuỗi quá đơn giản / dễ đoán phổ biến
export const SIMPLE_PATTERN_REGEX =
  /(?:0123|1234|2345|3456|4567|5678|6789|9876|8765|7654|6543|5432|4321|3210|abcd|bcde|cdef|qwert|asdfg|zxcvb|password|iloveyou)/i;

// Danh sách mật khẩu phổ biến / bị lộ đã biết
export const COMMON_LEAKED_PASSWORDS = new Set([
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
  'velmora@2026',
]);

const LEET_MAP: Record<string, string> = {
  '0': 'o',
  '1': 'i',
  '3': 'e',
  '4': 'a',
  '5': 's',
  '7': 't',
  '@': 'a',
  '$': 's',
  '!': 'i',
};

const normalizeLeetspeak = (str: string) =>
  String(str || '')
    .toLowerCase()
    .replace(/[013457@$!]/g, (ch) => LEET_MAP[ch] || ch);

const extractRawAlphaCore = (str: string) => String(str || '').toLowerCase().replace(/[^a-z]/g, '');
const extractLeetAlphaCore = (str: string) => normalizeLeetspeak(str).replace(/[^a-z]/g, '');

const levenshteinDistance = (a: string, b: string): number => {
  const m = a.length;
  const n = b.length;
  if (m === 0) return n;
  if (n === 0) return m;
  const dp = Array.from({ length: m + 1 }, () => new Array<number>(n + 1).fill(0));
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

const longestCommonSubstringLen = (a: string, b: string): number => {
  let maxLen = 0;
  const dp = new Array<number>(b.length + 1).fill(0);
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

const validatePasswordRules = (password: string, minLength: number, regex: RegExp, label: string) => {
  if (!password) {
    return { success: false, message: `Vui lòng nhập ${label.toLowerCase()}!` };
  }
  if (/\s/.test(password)) {
    return { success: false, message: `${label} không được chứa khoảng trắng!` };
  }
  if (password.length < minLength) {
    return { success: false, message: `${label} phải có ít nhất ${minLength} ký tự!` };
  }
  if (!/[a-z]/.test(password)) {
    return { success: false, message: `${label} phải chứa ít nhất 1 chữ cái thường (a-z)!` };
  }
  if (!/[A-Z]/.test(password)) {
    return { success: false, message: `${label} phải chứa ít nhất 1 chữ cái in hoa (A-Z)!` };
  }
  if (!/\d/.test(password)) {
    return { success: false, message: `${label} phải chứa ít nhất 1 chữ số (0-9)!` };
  }
  if (!/[^A-Za-z0-9\s]/.test(password)) {
    return { success: false, message: `${label} phải chứa ít nhất 1 ký tự đặc biệt (VD: @, #, $, !...)!` };
  }
  if (/(.)\1{3}/.test(password)) {
    return {
      success: false,
      message: `${label} quá đơn giản: không được lặp 1 ký tự liên tiếp 4 lần trở lên!`,
    };
  }
  if (SIMPLE_PATTERN_REGEX.test(password)) {
    return {
      success: false,
      message: `${label} quá đơn giản: không được chứa chuỗi dễ đoán như 1234, abcd, qwerty, password...`,
    };
  }
  if (COMMON_LEAKED_PASSWORDS.has(password.toLowerCase())) {
    return {
      success: false,
      message: `${label} nằm trong danh sách mật khẩu phổ biến/đã bị rò rỉ. Vui lòng chọn mật khẩu khác an toàn hơn!`,
    };
  }
  if (!regex.test(password)) {
    return {
      success: false,
      message: `${label} chưa đủ mạnh (tối thiểu ${minLength} ký tự, gồm chữ hoa, chữ thường, số và ký tự đặc biệt)!`,
    };
  }
  return { success: true };
};

export const authValidator = {
  validateUserPassword: (password: string) =>
    validatePasswordRules(password, 8, USER_PASSWORD_REGEX, 'Mật khẩu'),

  // Chính sách mật khẩu mạnh thống nhất (>= 12 ký tự) cho đăng ký, đổi mật khẩu và đặt lại mật khẩu
  validateNewPassword: (password: string, label = 'Mật khẩu') =>
    validatePasswordRules(password, 12, ADMIN_PASSWORD_REGEX, label),

  validateAdminPassword: (password: string) =>
    validatePasswordRules(password, 12, ADMIN_PASSWORD_REGEX, 'Mật khẩu quản trị'),

  checkPasswordSimilarity: (oldPassword: string, newPassword: string) => {
    const oldStr = String(oldPassword || '');
    const newStr = String(newPassword || '');
    if (!oldStr || !newStr) return { tooSimilar: false, message: '' };

    const oldLower = oldStr.toLowerCase();
    const newLower = newStr.toLowerCase();

    if (oldStr === newStr || oldLower === newLower) {
      return { tooSimilar: true, message: 'Mật khẩu mới không được trùng với mật khẩu cũ.' };
    }
    if (newLower === oldLower.split('').reverse().join('')) {
      return { tooSimilar: true, message: 'Mật khẩu mới không được là bản đảo ngược của mật khẩu cũ.' };
    }
    if (oldLower.length >= 4 && (newLower.includes(oldLower) || oldLower.includes(newLower))) {
      return { tooSimilar: true, message: 'Mật khẩu mới quá sát mật khẩu cũ (chứa trực tiếp mật khẩu cũ).' };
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
        message: 'Mật khẩu mới quá sát mật khẩu cũ (trùng phần gốc chữ cái, không chỉ đổi số hoặc ký tự đặc biệt).',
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
        message: 'Mật khẩu mới quá sát mật khẩu cũ (tương đồng sau khi quy đổi ký tự thay thế).',
      };
    }

    const dist = levenshteinDistance(oldLower, newLower);
    const maxLen = Math.max(oldLower.length, newLower.length);
    const similarity = maxLen > 0 ? 1 - dist / maxLen : 0;
    if (dist <= 3 || similarity >= 0.55) {
      return {
        tooSimilar: true,
        message: 'Mật khẩu mới quá sát mật khẩu cũ (độ khác biệt ký tự quá ít).',
      };
    }

    const lcs = longestCommonSubstringLen(oldLower, newLower);
    const minLen = Math.min(oldLower.length, newLower.length);
    if (lcs >= 5 && minLen > 0 && lcs / minLen >= 0.4) {
      return {
        tooSimilar: true,
        message: 'Mật khẩu mới quá sát mật khẩu cũ (có đoạn ký tự trùng lặp quá dài).',
      };
    }

    return { tooSimilar: false, message: '' };
  },

  validateLogin: (email: string, password: string) => {
    if (!email || !password) {
      return { success: false, message: 'Vui lòng nhập đầy đủ email và mật khẩu!' };
    }

    const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
    if (!emailRegex.test(email.trim())) {
      return { success: false, message: 'Định dạng email không hợp lệ!' };
    }

    const pwCheck = validatePasswordRules(password, 12, ADMIN_PASSWORD_REGEX, 'Mật khẩu');
    if (!pwCheck.success) {
      return pwCheck;
    }

    return { success: true };
  },

  validateRegister: (data: any) => {
    const { name, email, password, confirmPassword } = data;

    if (!name || !email || !password || !confirmPassword) {
      return { success: false, message: 'Vui lòng điền đầy đủ thông tin!' };
    }

    const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
    if (!emailRegex.test(email.trim())) {
      return { success: false, message: 'Email không hợp lệ!' };
    }

    const pwCheck = validatePasswordRules(password, 12, ADMIN_PASSWORD_REGEX, 'Mật khẩu');
    if (!pwCheck.success) {
      return pwCheck;
    }

    if (password !== confirmPassword) {
      return { success: false, message: 'Mật khẩu xác nhận không khớp!' };
    }

    return { success: true };
  },
};
