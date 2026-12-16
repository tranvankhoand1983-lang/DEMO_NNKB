import React, { createContext, useContext, useState } from 'react';
import { User } from '../types';
import api from '../services/api';
import { authValidator } from '../services/authValidator';

export interface AuthActionResult {
  success: boolean;
  requires2FA?: boolean;
  requiresPasswordChange?: boolean;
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
  login: (email: string, password: string, otpCode?: string) => Promise<AuthActionResult>;
  completeForcePasswordChange: (
    tempToken: string,
    currentPassword: string,
    newPassword: string
  ) => Promise<AuthActionResult>;
  loginWithGoogle: (token: string) => Promise<boolean>;
  register: (name: string, email: string, password: string) => Promise<AuthActionResult>;
  updateUser: (data: Partial<Pick<User, 'name' | 'email'>>) => void;
  logout: () => void;
}

const AuthContext = createContext<AuthContextType | undefined>(undefined);

const extractApiError = (err: any, fallback: string): string => {
  const data = err?.response?.data;
  if (typeof data === 'string' && data.trim()) return data;
  if (data && typeof data.message === 'string' && data.message.trim()) return data.message;
  return fallback;
};

export const AuthProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [user, setUser] = useState<User | null>(() => {
    const saved = sessionStorage.getItem('user');
    return saved ? JSON.parse(saved) : null;
  });
  const [isAuthOpen, setIsAuthOpen] = useState(false);
  const [authTab, setAuthTab] = useState<'login' | 'register'>('login');

  const openAuth = (tab: 'login' | 'register' = 'login') => {
    setAuthTab(tab);
    setIsAuthOpen(true);
  };
  const closeAuth = () => setIsAuthOpen(false);

  const persistSession = (token: string, userData: any, provider: 'email' | 'google' = 'email') => {
    const userName = userData.name || userData.fullName || (provider === 'google' ? 'Google User' : 'User');
    const role = userData.role ? (userData.role.toLowerCase() as 'admin' | 'customer') : 'customer';
    const formattedUser: User = {
      id: userData.id.toString(),
      name: userName,
      email: userData.email,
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
    closeAuth();
    return formattedUser;
  };

  const login = async (email: string, password: string, otpCode?: string): Promise<AuthActionResult> => {
    const validation = authValidator.validateLogin(email, password);
    if (!validation.success) {
      return { success: false, message: validation.message };
    }

    try {
      const response = await api.post('/account/login', otpCode ? { email, password, otpCode } : { email, password });
      if (response.data?.requires2FA) {
        return { success: false, requires2FA: true, message: response.data.message };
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
      console.error('Login error:', err);
      return {
        success: false,
        message: extractApiError(err, 'Email hoặc mật khẩu không đúng.'),
      };
    }
  };

  const completeForcePasswordChange = async (
    tempToken: string,
    currentPassword: string,
    newPassword: string
  ): Promise<AuthActionResult> => {
    const pwCheck = authValidator.validateAdminPassword(newPassword);
    if (!pwCheck.success) {
      return { success: false, message: pwCheck.message };
    }
    const simCheck = authValidator.checkPasswordSimilarity(currentPassword, newPassword);
    if (simCheck.tooSimilar) {
      return { success: false, message: simCheck.message };
    }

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
    }
  };

  const loginWithGoogle = async (token: string): Promise<boolean> => {
    try {
      const response = await api.post('/account/google-login', { token });
      const { token: jwtToken, user: userData } = response.data;
      persistSession(jwtToken, userData, 'google');
      return true;
    } catch (err) {
      console.error('Google login error:', err);
      return false;
    }
  };

  const register = async (name: string, email: string, password: string): Promise<AuthActionResult> => {
    const validation = authValidator.validateRegister({ name, email, password, confirmPassword: password });
    if (!validation.success) {
      return { success: false, message: validation.message };
    }

    try {
      const response = await api.post('/account/register', { fullName: name, email, password });
      const { token, user: userData } = response.data;
      const formattedUser = persistSession(token, userData, 'email');
      return { success: true, role: formattedUser.role };
    } catch (err: any) {
      console.error('Register error:', err);
      return {
        success: false,
        message: extractApiError(err, 'Email đã được đăng ký hoặc thông tin không hợp lệ.'),
      };
    }
  };

  const updateUser = (data: Partial<Pick<User, 'name' | 'email'>>) => {
    if (!user) return;
    const updated = { ...user, ...data };
    setUser(updated);
    sessionStorage.setItem('user', JSON.stringify(updated));
  };

  const logout = () => {
    api.post('/account/logout').catch(() => {});
    setUser(null);
    sessionStorage.removeItem('user');
    sessionStorage.removeItem('token');
    sessionStorage.removeItem('velmora_post_login_redirect');
  };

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
