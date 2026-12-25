import React, { createContext, useContext, useState, useCallback, useRef } from 'react';
import { User } from '../types';
import api from '../services/api';
import { authValidator } from '../services/authValidator';
import { disconnectChatSocket } from '../services/socket';

export interface CaptchaChallenge {
  captchaId: string;
  imageDataUrl: string;
  expiresInSeconds?: number;
}

export interface AuthActionResult {
  success: boolean;
  requires2FA?: boolean;
  twoFactorToken?: string;
  requiresPasswordChange?: boolean;
  requiresCaptcha?: boolean;
  captcha?: CaptchaChallenge;
  tempToken?: string;
  passwordAgeDays?: number;
  maxAgeDays?: number;
  message?: string;
  role?: string;
}

interface AuthContextType {
  user: User | null;
  isAuthenticated: boolean;
  isAuthOpen: boolean;
  authTab: 'login' | 'register';
  openAuth: (tab?: 'login' | 'register') => void;
  closeAuth: () => void;
  login: (
    email: string,
    password: string,
    otpCode?: string,
    captcha?: { captchaId: string; captchaAnswer: string },
    twoFactorToken?: string
  ) => Promise<AuthActionResult>;
  completeForcePasswordChange: (
    tempToken: string,
    currentPassword: string,
    newPassword: string
  ) => Promise<AuthActionResult>;
  loginWithGoogle: (token: string) => Promise<boolean>;
  register: (name: string, email: string, password: string) => Promise<AuthActionResult>;
  updateUser: (data: Partial<Pick<User, 'name' | 'email' | 'phone' | 'address'>>) => void;
  logout: () => void;
}

const AuthContext = createContext<AuthContextType | undefined>(undefined);

const extractApiError = (err: any, fallback: string): string => {
  const data = err?.response?.data;
  if (typeof data === 'string' && data.trim()) return data;
  if (data && typeof data.message === 'string' && data.message.trim()) return data.message;
  if (err?.code === 'ERR_NETWORK' || !err?.response) {
    return 'Không thể kết nối đến máy chủ. Vui lòng kiểm tra kết nối mạng và thử lại.';
  }
  return fallback;
};

export const AuthProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [user, setUser] = useState<User | null>(() => {
    try {
      const saved = sessionStorage.getItem('user');
      return saved ? JSON.parse(saved) : null;
    } catch {
      return null;
    }
  });
  const [isAuthOpen, setIsAuthOpen] = useState(false);
  const [authTab, setAuthTab] = useState<'login' | 'register'>('login');
  const inFlightRef = useRef(false);

  // Ổn định tham chiếu hàm bằng useCallback để KHÔNG kích hoạt lại useEffect gây kẹt modal
  const openAuth = useCallback((tab: 'login' | 'register' = 'login') => {
    setAuthTab(tab);
    setIsAuthOpen(true);
  }, []);

  const closeAuth = useCallback(() => {
    setIsAuthOpen(false);
  }, []);

  const persistSession = useCallback((token: string, userData: any, provider: 'email' | 'google' = 'email') => {
    const userName = userData.name || userData.fullName || (provider === 'google' ? 'Google User' : 'User');
    const role = userData.role ? (userData.role.toLowerCase() as 'admin' | 'customer') : 'customer';
    const formattedUser: User = {
      id: userData.id.toString(),
      name: userName,
      email: userData.email,
      phone: userData.phone || '',
      address: userData.address || userData.defaultAddress || '',
      avatar:
        userData.avatar ||
        userData.avatarUrl ||
        `https://ui-avatars.com/api/?name=${encodeURIComponent(userName)}&background=c9a96e&color=fff`,
      provider,
      role,
    };

    setUser(formattedUser);
    sessionStorage.setItem('user', JSON.stringify(formattedUser));
    sessionStorage.setItem('token', token);
    setIsAuthOpen(false);
    return formattedUser;
  }, []);

  const login = useCallback(
    async (
      email: string,
      password: string,
      otpCode?: string,
      captcha?: { captchaId: string; captchaAnswer: string },
      twoFactorToken?: string
    ): Promise<AuthActionResult> => {
      if (inFlightRef.current) {
        return { success: false, message: 'Đang xử lý yêu cầu đăng nhập, vui lòng đợi...' };
      }

      const validation = authValidator.validateLogin(email, password);
      if (!validation.success) {
        return { success: false, message: validation.message };
      }

      inFlightRef.current = true;
      try {
        const payload: any = { email: email.trim(), password };
        if (otpCode) payload.otpCode = otpCode;
        if (twoFactorToken) payload.twoFactorToken = twoFactorToken;
        if (captcha?.captchaId && captcha?.captchaAnswer) {
          payload.captchaId = captcha.captchaId;
          payload.captchaAnswer = captcha.captchaAnswer;
        }

        const response = await api.post('/account/login', payload);
        if (response.data?.requires2FA) {
          return {
            success: false,
            requires2FA: true,
            twoFactorToken: response.data.twoFactorToken,
            message: response.data.message,
          };
        }
        if (response.data?.requiresPasswordChange) {
          return {
            success: false,
            requiresPasswordChange: true,
            tempToken: response.data.tempToken,
            passwordAgeDays: response.data.passwordAgeDays,
            maxAgeDays: response.data.maxAgeDays || 30,
            message: response.data.message,
          };
        }
        const { token, user: userData } = response.data;
        const formattedUser = persistSession(token, userData, 'email');
        return { success: true, role: formattedUser.role };
      } catch (err: any) {
        const data = err?.response?.data;
        return {
          success: false,
          requiresCaptcha: Boolean(data?.requiresCaptcha),
          captcha: data?.captcha,
          message: extractApiError(err, 'Email hoặc mật khẩu không đúng.'),
        };
      } finally {
        inFlightRef.current = false;
      }
    },
    [persistSession]
  );

  const completeForcePasswordChange = useCallback(
    async (tempToken: string, currentPassword: string, newPassword: string): Promise<AuthActionResult> => {
      if (inFlightRef.current) {
        return { success: false, message: 'Đang xử lý yêu cầu, vui lòng đợi...' };
      }
      const pwCheck = authValidator.validateAdminPassword(newPassword);
      if (!pwCheck.success) {
        return { success: false, message: pwCheck.message };
      }
      const simCheck = authValidator.checkPasswordSimilarity(currentPassword, newPassword);
      if (simCheck.tooSimilar) {
        return { success: false, message: simCheck.message };
      }

      inFlightRef.current = true;
      try {
        const response = await api.post('/account/force-change-password', {
          tempToken,
          currentPassword,
          newPassword,
        });
        const { token, user: userData } = response.data;
        const formattedUser = persistSession(token, userData, 'email');
        return { success: true, role: formattedUser.role };
      } catch (err: any) {
        return {
          success: false,
          message: extractApiError(err, 'Không thể cập nhật mật khẩu mới. Vui lòng thử lại.'),
        };
      } finally {
        inFlightRef.current = false;
      }
    },
    [persistSession]
  );

  const loginWithGoogle = useCallback(
    async (token: string): Promise<boolean> => {
      if (inFlightRef.current) return false;
      inFlightRef.current = true;
      try {
        const response = await api.post('/account/google-login', { token });
        const { token: jwtToken, user: userData } = response.data;
        persistSession(jwtToken, userData, 'google');
        return true;
      } catch (err) {
        console.error('Google login error:', err);
        return false;
      } finally {
        inFlightRef.current = false;
      }
    },
    [persistSession]
  );

  const register = useCallback(
    async (name: string, email: string, password: string): Promise<AuthActionResult> => {
      if (inFlightRef.current) {
        return { success: false, message: 'Đang xử lý yêu cầu đăng ký, vui lòng đợi...' };
      }
      const validation = authValidator.validateRegister({ name, email, password, confirmPassword: password });
      if (!validation.success) {
        return { success: false, message: validation.message };
      }

      inFlightRef.current = true;
      try {
        const response = await api.post('/account/register', { fullName: name.trim(), email: email.trim(), password });
        const { token, user: userData } = response.data;
        const formattedUser = persistSession(token, userData, 'email');
        return { success: true, role: formattedUser.role };
      } catch (err: any) {
        return {
          success: false,
          message: extractApiError(err, 'Email đã được đăng ký hoặc thông tin không hợp lệ.'),
        };
      } finally {
        inFlightRef.current = false;
      }
    },
    [persistSession]
  );

  const updateUser = useCallback((data: Partial<Pick<User, 'name' | 'email' | 'phone' | 'address'>>) => {
    setUser((prev) => {
      if (!prev) return prev;
      const updated = { ...prev, ...data };
      sessionStorage.setItem('user', JSON.stringify(updated));
      return updated;
    });
  }, []);

  const logout = useCallback(() => {
    // Chụp lại token trước khi xóa khỏi sessionStorage để gửi chắc chắn lên Backend thu hồi phiên & xóa Cookie
    const currentToken = sessionStorage.getItem('token');
    api
      .post(
        '/account/logout',
        {},
        currentToken ? { headers: { Authorization: `Bearer ${currentToken}` } } : undefined
      )
      .catch(() => {});
    disconnectChatSocket();
    setUser(null);
    setIsAuthOpen(false);
    sessionStorage.removeItem('user');
    sessionStorage.removeItem('token');
    sessionStorage.removeItem('velmora_post_login_redirect');
  }, []);

  return (
    <AuthContext.Provider
      value={{
        user,
        isAuthenticated: !!user,
        isAuthOpen,
        authTab,
        openAuth,
        closeAuth,
        login,
        completeForcePasswordChange,
        loginWithGoogle,
        register,
        updateUser,
        logout,
      }}
    >
      {children}
    </AuthContext.Provider>
  );
};

export const useAuth = () => {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('useAuth must be inside AuthProvider');
  return ctx;
};
