import React, { useState, useEffect, useRef, useCallback } from 'react';
import { useNavigate } from 'react-router-dom';
import { useGoogleLogin } from '@react-oauth/google';
import { useAuth, CaptchaChallenge } from '../../store/AuthContext';
import { consumePostLoginRedirect } from '../../store/MessagingContext';
import api from '../../services/api';
import { authValidator, SIMPLE_PATTERN_REGEX, COMMON_LEAKED_PASSWORDS } from '../../services/authValidator';
import './AuthModal.css';

const AuthModal: React.FC = () => {
  const {
    isAuthOpen,
    authTab,
    openAuth,
    closeAuth,
    login,
    completeForcePasswordChange,
    loginWithGoogle,
    register,
  } = useAuth();
  const navigate = useNavigate();

  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [isLoading, setIsLoading] = useState(false);
  const [error, setError] = useState('');
  const [isForgotPassword, setIsForgotPassword] = useState(false);
  const [successMessage, setSuccessMessage] = useState('');
  const [requires2FA, setRequires2FA] = useState(false);
  const [twoFactorToken, setTwoFactorToken] = useState('');
  const [otpCode, setOtpCode] = useState('');
  const [captchaData, setCaptchaData] = useState<CaptchaChallenge | null>(null);
  const [captchaAnswer, setCaptchaAnswer] = useState('');
  const [captchaLoading, setCaptchaLoading] = useState(false);
  const [captchaLoadError, setCaptchaLoadError] = useState(false);
  const [forceChangeInfo, setForceChangeInfo] = useState<{
    tempToken: string;
    passwordAgeDays?: number;
    maxAgeDays: number;
    message: string;
  } | null>(null);
  const [newAdminPassword, setNewAdminPassword] = useState('');
  const [confirmAdminPassword, setConfirmAdminPassword] = useState('');

  // Khóa đồng bộ ngăn nhấn đúp / nhấn liên tiếp gửi nhiều request trùng nhau
  const submittingRef = useRef(false);
  const captchaFetchingRef = useRef(false);

  const resetTransientStates = useCallback(() => {
    setName('');
    setEmail('');
    setPassword('');
    setConfirmPassword('');
    setShowPassword(false);
    setIsForgotPassword(false);
    setRequires2FA(false);
    setTwoFactorToken('');
    setOtpCode('');
    setCaptchaData(null);
    setCaptchaAnswer('');
    setCaptchaLoadError(false);
    setForceChangeInfo(null);
    setNewAdminPassword('');
    setConfirmAdminPassword('');
    setError('');
    setSuccessMessage('');
    setIsLoading(false);
    submittingRef.current = false;
  }, []);

  const handleClose = useCallback(() => {
    resetTransientStates();
    closeAuth();
  }, [closeAuth, resetTransientStates]);

  // Đóng bằng phím ESC + quản lý khóa cuộn body an toàn + xóa sạch dữ liệu nhập khi đóng modal
  useEffect(() => {
    if (!isAuthOpen) {
      document.body.style.overflow = '';
      resetTransientStates();
      return;
    }

    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';

    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        handleClose();
      }
    };
    window.addEventListener('keydown', handleKeyDown);

    return () => {
      document.body.style.overflow = prevOverflow;
      window.removeEventListener('keydown', handleKeyDown);
    };
  }, [isAuthOpen, handleClose, resetTransientStates]);

  const fetchCaptcha = useCallback(async () => {
    if (captchaFetchingRef.current) return;
    captchaFetchingRef.current = true;
    setCaptchaLoading(true);
    setCaptchaLoadError(false);
    try {
      const res = await api.get('/account/captcha');
      setCaptchaData(res.data);
      setCaptchaAnswer('');
    } catch (err: any) {
      setCaptchaLoadError(true);
      if (err?.response?.status === 429 && err?.response?.data?.message) {
        setError(err.response.data.message);
      }
    } finally {
      setCaptchaLoading(false);
      captchaFetchingRef.current = false;
    }
  }, []);

  // Tự động tải mã CAPTCHA ngay khi mở form Đăng nhập (trừ lúc đang ở bước 2FA / Quên mật khẩu / Đổi mật khẩu quản trị)
  useEffect(() => {
    if (
      isAuthOpen &&
      authTab === 'login' &&
      !isForgotPassword &&
      !requires2FA &&
      !forceChangeInfo &&
      !captchaData &&
      !captchaLoadError
    ) {
      fetchCaptcha();
    }
  }, [isAuthOpen, authTab, isForgotPassword, requires2FA, forceChangeInfo, captchaData, captchaLoadError, fetchCaptcha]);

  const handleSwitchTab = (tab: 'login' | 'register') => {
    if (isLoading) return;
    setError('');
    setSuccessMessage('');
    setRequires2FA(false);
    setTwoFactorToken('');
    setOtpCode('');
    setCaptchaData(null);
    setCaptchaAnswer('');
    setCaptchaLoadError(false);
    setIsForgotPassword(false);
    openAuth(tab);
  };

  const refreshCaptcha = async () => {
    setError('');
    await fetchCaptcha();
  };

  const handleForgotPasswordSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (submittingRef.current || isLoading) return;
    setError('');
    setSuccessMessage('');

    const cleanEmail = email.trim();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanEmail)) {
      setError('Vui lòng nhập địa chỉ email hợp lệ.');
      return;
    }

    submittingRef.current = true;
    setIsLoading(true);
    try {
      const res = await api.post('/account/forgot-password', { email: cleanEmail });
      setSuccessMessage(
        res.data?.message ||
          'Nếu địa chỉ email đã được đăng ký, chúng tôi đã gửi liên kết đặt lại mật khẩu qua email (hiệu lực 15 phút).'
      );
    } catch (err: any) {
      setError(err.response?.data?.message || 'Không thể gửi yêu cầu đặt lại mật khẩu. Vui lòng thử lại.');
    } finally {
      setIsLoading(false);
      submittingRef.current = false;
    }
  };

  const googleLogin = useGoogleLogin({
    onSuccess: async (tokenResponse) => {
      if (submittingRef.current) return;
      submittingRef.current = true;
      setIsLoading(true);
      try {
        const ok = await loginWithGoogle(tokenResponse.access_token);
        if (!ok) {
          setError('Đăng nhập bằng Google thất bại.');
        } else {
          resetTransientStates();
          const redirectPath = consumePostLoginRedirect();
          if (redirectPath) navigate(redirectPath);
        }
      } finally {
        setIsLoading(false);
        submittingRef.current = false;
      }
    },
    onError: () => setError('Lỗi khi kết nối Google.'),
  });

  if (!isAuthOpen) return null;

  const handleGoogle = () => {
    if (submittingRef.current || isLoading) return;
    setError('');
    googleLogin();
  };

  const handleForcePasswordSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!forceChangeInfo || submittingRef.current || isLoading) return;
    setError('');

    const pwCheck = authValidator.validateAdminPassword(newAdminPassword);
    if (!pwCheck.success) {
      setError(pwCheck.message || 'Mật khẩu quản trị chưa đủ mạnh.');
      return;
    }
    const simCheck = authValidator.checkPasswordSimilarity(password, newAdminPassword);
    if (simCheck.tooSimilar) {
      setError(simCheck.message);
      return;
    }
    if (newAdminPassword !== confirmAdminPassword) {
      setError('Mật khẩu xác nhận không khớp.');
      return;
    }

    submittingRef.current = true;
    setIsLoading(true);
    try {
      const res = await completeForcePasswordChange(forceChangeInfo.tempToken, password, newAdminPassword);
      if (!res.success) {
        setError(res.message || 'Không thể cập nhật mật khẩu mới.');
      } else {
        setPassword('');
        resetTransientStates();
        const redirectPath = consumePostLoginRedirect();
        navigate(redirectPath && redirectPath.startsWith('/admin') ? redirectPath : '/admin');
      }
    } catch {
      setError('Có lỗi xảy ra. Vui lòng thử lại.');
    } finally {
      setIsLoading(false);
      submittingRef.current = false;
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (submittingRef.current || isLoading) return;
    setError('');

    if (authTab === 'login') {
      const clientCheck = authValidator.validateLogin(email, password);
      if (!clientCheck.success) {
        setError(clientCheck.message || 'Thông tin đăng nhập không hợp lệ.');
        return;
      }
      if (!requires2FA) {
        if (!captchaData) {
          setError('Mã xác minh CAPTCHA chưa sẵn sàng. Vui lòng bấm "Tải lại mã" rồi thử lại.');
          fetchCaptcha();
          return;
        }
        const cleanCaptcha = captchaAnswer.trim().toUpperCase();
        if (!cleanCaptcha) {
          setError('Vui lòng nhập mã xác minh CAPTCHA.');
          return;
        }
        if (!/^[A-Z0-9]{5}$/.test(cleanCaptcha)) {
          setError('Mã xác minh CAPTCHA phải gồm đúng 5 ký tự trong ảnh.');
          return;
        }
      } else if (!otpCode.trim()) {
        setError('Vui lòng nhập mã xác thực 2FA (6 chữ số).');
        return;
      }

      submittingRef.current = true;
      setIsLoading(true);
      try {
        const res = await login(
          email,
          password,
          requires2FA ? otpCode : undefined,
          !requires2FA && captchaData ? { captchaId: captchaData.captchaId, captchaAnswer: captchaAnswer.trim() } : undefined,
          requires2FA ? twoFactorToken : undefined
        );
        if (res.requires2FA) {
          setRequires2FA(true);
          setTwoFactorToken(res.twoFactorToken || '');
          setCaptchaData(null);
          setCaptchaAnswer('');
          setError('');
        } else if (res.requiresPasswordChange && res.tempToken) {
          setRequires2FA(false);
          setTwoFactorToken('');
          setOtpCode('');
          setCaptchaData(null);
          setCaptchaAnswer('');
          setForceChangeInfo({
            tempToken: res.tempToken,
            passwordAgeDays: res.passwordAgeDays,
            maxAgeDays: res.maxAgeDays || 30,
            message: res.message || 'Mật khẩu quản trị đã quá 30 ngày chưa đổi. Vui lòng cập nhật mật khẩu mới.',
          });
          setError('');
        } else if (!res.success) {
          if (res.requiresCaptcha && res.captcha) {
            if (requires2FA) {
              setRequires2FA(false);
              setTwoFactorToken('');
              setOtpCode('');
            }
            setCaptchaData(res.captcha);
            setCaptchaAnswer('');
            setCaptchaLoadError(false);
          }
          setError(
            res.message ||
              (requires2FA ? 'Mã xác thực 2FA không đúng hoặc đã hết hạn.' : 'Email hoặc mật khẩu không chính xác.')
          );
        } else {
          setPassword('');
          resetTransientStates();
          const isAdminLogin = res.role === 'admin' || email.trim().toLowerCase() === 'admin@velmora.com';
          const redirectPath = consumePostLoginRedirect();
          if (isAdminLogin) {
            navigate(redirectPath && redirectPath.startsWith('/admin') ? redirectPath : '/admin');
          } else if (redirectPath) {
            navigate(redirectPath);
          }
        }
      } catch {
        setError('Có lỗi kết nối. Vui lòng thử lại.');
      } finally {
        setIsLoading(false);
        submittingRef.current = false;
      }
    } else {
      const regCheck = authValidator.validateRegister({ name, email, password, confirmPassword });
      if (!regCheck.success) {
        setError(regCheck.message || 'Thông tin đăng ký không hợp lệ.');
        return;
      }

      submittingRef.current = true;
      setIsLoading(true);
      try {
        const res = await register(name, email, password);
        if (!res.success) {
          setError(res.message || 'Email đã được đăng ký hoặc thông tin không hợp lệ.');
        } else {
          setPassword('');
          setConfirmPassword('');
          resetTransientStates();
          const redirectPath = consumePostLoginRedirect();
          if (redirectPath) navigate(redirectPath);
        }
      } catch {
        setError('Có lỗi xảy ra khi đăng ký. Vui lòng thử lại.');
      } finally {
        setIsLoading(false);
        submittingRef.current = false;
      }
    }
  };

  return (
    <>
      <div className="overlay auth-overlay" onClick={handleClose} />
      <div className="auth-modal" role="dialog" aria-modal="true" onClick={(e) => e.stopPropagation()}>
        {/* Header */}
        <button type="button" className="auth-modal__close" onClick={handleClose} aria-label="Đóng">
          <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5">
            <line x1="18" y1="6" x2="6" y2="18" />
            <line x1="6" y1="6" x2="18" y2="18" />
          </svg>
        </button>

        <div className="auth-modal__logo">
          <span className="auth-modal__logo-text">VELMORA</span>
          <span className="auth-modal__logo-sub">JEWELRY HOUSE</span>
        </div>

        {forceChangeInfo ? (
          <>
            <div style={{ textAlign: 'center', marginBottom: '16px' }}>
              <h3 style={{ fontSize: '18px', fontWeight: 600, color: '#c0392b' }}>
                Yêu Cầu Đổi Mật Khẩu Quản Trị
              </h3>
              <p style={{ fontSize: '12px', color: '#555', marginTop: '6px', lineHeight: 1.5 }}>
                {forceChangeInfo.message}
              </p>
            </div>

            <form className="auth-modal__form" onSubmit={handleForcePasswordSubmit}>
              <div className="form-group">
                <label htmlFor="auth-admin-new-pass">Mật khẩu quản trị mới (&ge; 12 ký tự)</label>
                <div className="auth-modal__password-wrapper">
                  <input
                    id="auth-admin-new-pass"
                    type={showPassword ? 'text' : 'password'}
                    className="form-control"
                    placeholder="VD: Velmora#Guard26!"
                    value={newAdminPassword}
                    onChange={(e) => { setNewAdminPassword(e.target.value); setError(''); }}
                    required
                    autoFocus
                    autoComplete="new-password"
                  />
                  <button
                    type="button"
                    className="auth-modal__password-toggle"
                    onClick={() => setShowPassword(!showPassword)}
                  >
                    {showPassword ? 'Ẩn' : 'Hiện'}
                  </button>
                </div>
                <div style={{ fontSize: '11px', color: '#666', marginTop: '6px', lineHeight: 1.5 }}>
                  <div>• Tối thiểu 12 ký tự, không khoảng trắng, có chữ hoa, thường, số và ký tự đặc biệt</div>
                  <div>• Không chứa chuỗi đơn giản (1234, abcd, qwerty...) và <strong>không được sát với mật khẩu cũ</strong></div>
                </div>
              </div>

              <div className="form-group">
                <label htmlFor="auth-admin-confirm-pass">Xác nhận mật khẩu mới</label>
                <input
                  id="auth-admin-confirm-pass"
                  type={showPassword ? 'text' : 'password'}
                  className="form-control"
                  placeholder="Nhập lại mật khẩu mới"
                  value={confirmAdminPassword}
                  onChange={(e) => { setConfirmAdminPassword(e.target.value); setError(''); }}
                  required
                  autoComplete="new-password"
                />
              </div>

              {error && <p className="auth-modal__error">{error}</p>}

              <button
                type="submit"
                className="btn-primary auth-modal__submit"
                disabled={isLoading || (authTab === 'login' && !requires2FA && (captchaLoading || !captchaData))}
              >
                {isLoading ? <span className="auth-modal__spinner" /> : 'Cập Nhật & Đăng Nhập Admin'}
              </button>
            </form>

            <p className="auth-modal__switch" style={{ marginTop: '16px' }}>
              <button
                type="button"
                onClick={() => {
                  setForceChangeInfo(null);
                  setNewAdminPassword('');
                  setConfirmAdminPassword('');
                  setCaptchaData(null);
                  setCaptchaAnswer('');
                  setCaptchaLoadError(false);
                  setError('');
                }}
              >
                Quay lại Đăng nhập
              </button>
            </p>
          </>
        ) : isForgotPassword ? (
          <>
            <div className="auth-modal__forgot-header" style={{ textAlign: 'center', marginBottom: '20px' }}>
              <h3 style={{ fontSize: '20px', fontWeight: 600, color: '#333' }}>Quên Mật Khẩu</h3>
              <p style={{ fontSize: '13px', color: '#666', marginTop: '8px', lineHeight: 1.5 }}>
                Nhập email đã đăng ký để nhận liên kết đặt lại mật khẩu an toàn qua email (chỉ dùng 1 lần, hiệu lực 15 phút).
              </p>
            </div>

            <form className="auth-modal__form" onSubmit={handleForgotPasswordSubmit}>
              <div className="form-group">
                <label htmlFor="auth-forgot-email">Email tài khoản</label>
                <input
                  id="auth-forgot-email"
                  type="email"
                  className="form-control"
                  placeholder="email@example.com"
                  value={email}
                  onChange={(e) => { setEmail(e.target.value); setError(''); }}
                  required
                  autoComplete="email"
                />
              </div>

              {error && <p className="auth-modal__error">{error}</p>}
              {successMessage && (
                <div
                  className="auth-modal__success"
                  style={{
                    color: '#1e8449',
                    backgroundColor: '#eafaf1',
                    padding: '12px',
                    borderRadius: '4px',
                    fontSize: '13px',
                    marginBottom: '8px',
                    lineHeight: '1.5',
                    border: '1px solid #abebc6',
                  }}
                >
                  {successMessage}
                </div>
              )}

              <button
                type="submit"
                className="btn-primary auth-modal__submit"
                disabled={isLoading || (authTab === 'login' && !requires2FA && (captchaLoading || !captchaData))}
              >
                {isLoading ? <span className="auth-modal__spinner" /> : 'Gửi Liên Kết Đặt Lại Mật Khẩu'}
              </button>
            </form>

            <p className="auth-modal__switch" style={{ marginTop: '20px' }}>
              <button
                type="button"
                onClick={() => {
                  setIsForgotPassword(false);
                  setCaptchaData(null);
                  setCaptchaAnswer('');
                  setCaptchaLoadError(false);
                  setError('');
                  setSuccessMessage('');
                }}
              >
                Quay lại Đăng nhập
              </button>
            </p>
          </>
        ) : (
          <>
            {/* Tabs */}
            <div className="auth-modal__tabs">
              <button
                type="button"
                className={`auth-modal__tab ${authTab === 'login' ? 'active' : ''}`}
                onClick={() => handleSwitchTab('login')}
              >
                Đăng Nhập
              </button>
              <button
                type="button"
                className={`auth-modal__tab ${authTab === 'register' ? 'active' : ''}`}
                onClick={() => handleSwitchTab('register')}
              >
                Đăng Ký
              </button>
            </div>

            {/* Google Button */}
            <button type="button" className="auth-modal__google-btn" onClick={handleGoogle} disabled={isLoading}>
              <svg width="18" height="18" viewBox="0 0 24 24">
                <path fill="#4285F4" d="M22.56 12.25c0-.78-.07-1.53-.2-2.25H12v4.26h5.92c-.26 1.37-1.04 2.53-2.21 3.31v2.77h3.57c2.08-1.92 3.28-4.74 3.28-8.09z" />
                <path fill="#34A853" d="M12 23c2.97 0 5.46-.98 7.28-2.66l-3.57-2.77c-.98.66-2.23 1.06-3.71 1.06-2.86 0-5.29-1.93-6.16-4.53H2.18v2.84C3.99 20.53 7.7 23 12 23z" />
                <path fill="#FBBC05" d="M5.84 14.09c-.22-.66-.35-1.36-.35-2.09s.13-1.43.35-2.09V7.07H2.18C1.43 8.55 1 10.22 1 12s.43 3.45 1.18 4.93l2.85-2.22.81-.62z" />
                <path fill="#EA4335" d="M12 5.38c1.62 0 3.06.56 4.21 1.64l3.15-3.15C17.45 2.09 14.97 1 12 1 7.7 1 3.99 3.47 2.18 7.07l3.66 2.84c.87-2.6 3.3-4.53 6.16-4.53z" />
              </svg>
              Tiếp tục với Google
            </button>

            <div className="auth-modal__divider">
              <span>hoặc</span>
            </div>

            {/* Form */}
            <form className="auth-modal__form" onSubmit={handleSubmit} autoComplete="off">
              {authTab === 'register' && (
                <div className="form-group">
                  <label htmlFor="auth-name">Họ và tên</label>
                  <input
                    id="auth-name"
                    type="text"
                    className="form-control"
                    placeholder="Nguyễn Văn A"
                    value={name}
                    onChange={(e) => setName(e.target.value)}
                    required
                    autoComplete="off"
                  />
                </div>
              )}

              <div className="form-group">
                <label htmlFor="auth-email">Email</label>
                <input
                  id="auth-email"
                  type="email"
                  className="form-control"
                  placeholder="email@example.com"
                  value={email}
                  onChange={(e) => {
                    setEmail(e.target.value);
                    setError('');
                    if (requires2FA) {
                      setRequires2FA(false);
                      setTwoFactorToken('');
                      setOtpCode('');
                      setCaptchaData(null);
                      setCaptchaAnswer('');
                      setCaptchaLoadError(false);
                    }
                  }}
                  required
                  autoComplete="off"
                />
              </div>

              <div className="form-group">
                <label htmlFor="auth-password">Mật khẩu</label>
                <div className="auth-modal__password-wrapper">
                  <input
                    id="auth-password"
                    type={showPassword ? 'text' : 'password'}
                    className="form-control"
                    placeholder="••••••••"
                    value={password}
                    onChange={(e) => { setPassword(e.target.value); setError(''); }}
                    required
                    autoComplete="new-password"
                  />
                  <button
                    type="button"
                    className="auth-modal__password-toggle"
                    onClick={() => setShowPassword(!showPassword)}
                    aria-label={showPassword ? 'Ẩn mật khẩu' : 'Hiển thị mật khẩu'}
                  >
                    {showPassword ? (
                      <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5">
                        <path d="M17.94 17.94A10.07 10.07 0 0112 20c-7 0-11-8-11-8a18.45 18.45 0 015.06-5.94M9.9 4.24A9.12 9.12 0 0112 4c7 0 11 8 11 8a18.5 18.5 0 01-2.16 3.19m-6.72-1.07a3 3 0 11-4.24-4.24" />
                        <line x1="1" y1="1" x2="23" y2="23" />
                      </svg>
                    ) : (
                      <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5">
                        <path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z" />
                        <circle cx="12" cy="12" r="3" />
                      </svg>
                    )}
                  </button>
                </div>
                {authTab === 'register' && (
                  <div style={{ fontSize: '11px', color: '#c0392b', marginTop: '6px', lineHeight: 1.5, display: 'flex', flexWrap: 'wrap', gap: '4px 10px' }}>
                    <span style={{ color: password.length >= 12 ? '#27ae60' : '#c0392b' }}>✓ &ge; 12 ký tự</span>
                    <span style={{ color: /[A-Z]/.test(password) ? '#27ae60' : '#c0392b' }}>✓ Chữ hoa</span>
                    <span style={{ color: /[a-z]/.test(password) ? '#27ae60' : '#c0392b' }}>✓ Chữ thường</span>
                    <span style={{ color: /\d/.test(password) ? '#27ae60' : '#c0392b' }}>✓ Số</span>
                    <span style={{ color: /[^A-Za-z0-9\s]/.test(password) ? '#27ae60' : '#c0392b' }}>✓ Ký tự đặc biệt</span>
                    <span
                      style={{
                        color:
                          password &&
                          !/\s/.test(password) &&
                          !/(.)\1{3}/.test(password) &&
                          !SIMPLE_PATTERN_REGEX.test(password) &&
                          !COMMON_LEAKED_PASSWORDS.has(password.toLowerCase())
                            ? '#27ae60'
                            : '#c0392b',
                      }}
                    >
                      ✓ Không phổ biến / đơn giản
                    </span>
                  </div>
                )}
              </div>

              {authTab === 'login' && requires2FA && (
                <div className="form-group">
                  <label htmlFor="auth-otp">Mã xác thực 2FA (6 chữ số từ Authenticator)</label>
                  <input
                    id="auth-otp"
                    type="text"
                    maxLength={6}
                    className="form-control"
                    placeholder="Nhập 6 chữ số OTP"
                    value={otpCode}
                    onChange={(e) => setOtpCode(e.target.value.replace(/\D/g, ''))}
                    required
                    autoFocus
                  />
                </div>
              )}

              {authTab === 'login' && !requires2FA && (
                <div className="form-group">
                  <label htmlFor="auth-captcha">Xác minh bảo mật (CAPTCHA)</label>
                  <div style={{ display: 'flex', alignItems: 'center', gap: '10px', marginBottom: '8px' }}>
                    {captchaData ? (
                      <img
                        src={captchaData.imageDataUrl}
                        alt="Mã xác minh CAPTCHA"
                        style={{ height: '48px', borderRadius: '4px', border: '1px solid #e0d8cc' }}
                      />
                    ) : (
                      <div
                        style={{
                          height: '48px',
                          minWidth: '158px',
                          borderRadius: '4px',
                          border: '1px solid #e0d8cc',
                          background: '#faf7f2',
                          display: 'flex',
                          alignItems: 'center',
                          justifyContent: 'center',
                          fontSize: '12px',
                          color: captchaLoadError ? '#c0392b' : '#777',
                          padding: '0 12px',
                        }}
                      >
                        {captchaLoadError ? 'Không tải được mã' : 'Đang tải mã...'}
                      </div>
                    )}
                    <button
                      type="button"
                      className="btn-outline"
                      onClick={refreshCaptcha}
                      disabled={captchaLoading || isLoading}
                      style={{ padding: '8px 12px', fontSize: '12px' }}
                    >
                      {captchaLoading ? 'Đang tải...' : captchaLoadError ? 'Tải lại mã' : 'Đổi mã'}
                    </button>
                  </div>
                  <input
                    id="auth-captcha"
                    type="text"
                    maxLength={5}
                    className="form-control"
                    placeholder="Nhập 5 ký tự trong ảnh"
                    value={captchaAnswer}
                    onChange={(e) => {
                      setCaptchaAnswer(e.target.value.replace(/[^a-zA-Z0-9]/g, '').toUpperCase().slice(0, 5));
                      setError('');
                    }}
                    required
                    autoComplete="off"
                    spellCheck={false}
                  />
                </div>
              )}

              {authTab === 'register' && (
                <div className="form-group">
                  <label htmlFor="auth-confirm">Xác nhận mật khẩu</label>
                  <input
                    id="auth-confirm"
                    type={showPassword ? 'text' : 'password'}
                    className="form-control"
                    placeholder="••••••••"
                    value={confirmPassword}
                    onChange={(e) => { setConfirmPassword(e.target.value); setError(''); }}
                    required
                    autoComplete="new-password"
                  />
                </div>
              )}

              {authTab === 'login' && (
                <div className="auth-modal__forgot">
                  <button
                    type="button"
                    onClick={() => {
                      setIsForgotPassword(true);
                      setError('');
                      setSuccessMessage('');
                    }}
                  >
                    Quên mật khẩu?
                  </button>
                </div>
              )}

              {error && <p className="auth-modal__error">{error}</p>}

              <button
                type="submit"
                className="btn-primary auth-modal__submit"
                disabled={isLoading || (authTab === 'login' && !requires2FA && (captchaLoading || !captchaData))}
              >
                {isLoading ? (
                  <span className="auth-modal__spinner" />
                ) : authTab === 'login' ? (
                  'Đăng Nhập'
                ) : (
                  'Tạo Tài Khoản'
                )}
              </button>
            </form>

            {/* Switch Tab */}
            <p className="auth-modal__switch">
              {authTab === 'login' ? 'Chưa có tài khoản? ' : 'Đã có tài khoản? '}
              <button type="button" onClick={() => handleSwitchTab(authTab === 'login' ? 'register' : 'login')}>
                {authTab === 'login' ? 'Đăng ký ngay' : 'Đăng nhập'}
              </button>
            </p>
          </>
        )}
      </div>
    </>
  );
};

export default AuthModal;
