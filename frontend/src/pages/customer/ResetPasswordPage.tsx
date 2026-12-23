import React, { useState, useEffect, useRef } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import api from '../../services/api';
import { useAuth } from '../../store/AuthContext';
import { authValidator, SIMPLE_PATTERN_REGEX, COMMON_LEAKED_PASSWORDS } from '../../services/authValidator';

const ResetPasswordPage: React.FC = () => {
  const [searchParams] = useSearchParams();
  const token = (searchParams.get('token') || '').trim();
  const { openAuth } = useAuth();

  const [verifying, setVerifying] = useState(true);
  const [tokenValid, setTokenValid] = useState(false);
  const [tokenError, setTokenError] = useState('');

  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [showPass, setShowPass] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState('');
  const [done, setDone] = useState(false);
  const submittingRef = useRef(false);

  useEffect(() => {
    if (!token) {
      setVerifying(false);
      setTokenValid(false);
      setTokenError('Thiếu mã xác thực đặt lại mật khẩu.');
      return;
    }
    let mounted = true;
    api
      .get(`/account/reset-password/verify?token=${encodeURIComponent(token)}`)
      .then((res) => {
        if (!mounted) return;
        setTokenValid(Boolean(res.data?.valid));
      })
      .catch((err) => {
        if (!mounted) return;
        setTokenValid(false);
        setTokenError(
          err.response?.data?.message || 'Liên kết đặt lại mật khẩu không hợp lệ, đã hết hạn hoặc đã được sử dụng.'
        );
      })
      .finally(() => {
        if (mounted) setVerifying(false);
      });
    return () => {
      mounted = false;
    };
  }, [token]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (submittingRef.current || submitting) return;
    setError('');

    const pwCheck = authValidator.validateNewPassword(newPassword, 'Mật khẩu mới');
    if (!pwCheck.success) {
      setError(pwCheck.message || 'Mật khẩu mới chưa đạt chuẩn an toàn.');
      return;
    }
    if (newPassword !== confirmPassword) {
      setError('Mật khẩu xác nhận không khớp.');
      return;
    }

    submittingRef.current = true;
    setSubmitting(true);
    try {
      await api.post('/account/reset-password', { token, newPassword });
      setDone(true);
      setNewPassword('');
      setConfirmPassword('');
    } catch (err: any) {
      setError(err.response?.data?.message || 'Không thể đặt lại mật khẩu. Vui lòng thử lại.');
    } finally {
      setSubmitting(false);
      submittingRef.current = false;
    }
  };

  return (
    <div
      className="page-content"
      style={{
        minHeight: 'calc(100vh - 160px)',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        padding: '48px 20px',
        background: '#f8f6f2',
      }}
    >
      <div
        style={{
          width: '100%',
          maxWidth: '460px',
          background: '#fff',
          border: '1px solid #e6dfd4',
          borderRadius: '8px',
          padding: '36px 32px',
          boxShadow: '0 8px 28px rgba(0,0,0,0.06)',
        }}
      >
        <div style={{ textAlign: 'center', marginBottom: '24px' }}>
          <div style={{ fontFamily: 'var(--font-serif)', fontSize: '24px', letterSpacing: '5px' }}>VELMORA</div>
          <div style={{ fontSize: '9px', letterSpacing: '3px', color: 'var(--color-gold)', marginTop: '2px' }}>
            ĐẶT LẠI MẬT KHẨU AN TOÀN
          </div>
        </div>

        {verifying ? (
          <p style={{ textAlign: 'center', color: '#666', fontSize: '14px' }}>Đang xác minh liên kết bảo mật...</p>
        ) : done ? (
          <div style={{ textAlign: 'center' }}>
            <div
              style={{
                padding: '16px',
                background: '#eafaf1',
                border: '1px solid #abebc6',
                borderRadius: '6px',
                color: '#1e8449',
                fontSize: '14px',
                marginBottom: '20px',
                lineHeight: 1.6,
              }}
            >
              Đặt lại mật khẩu thành công! Tất cả các phiên đăng nhập cũ đã được thu hồi. Bạn có thể đăng nhập bằng mật khẩu mới ngay bây giờ.
            </div>
            <div style={{ display: 'flex', gap: '12px', justifyContent: 'center', flexWrap: 'wrap' }}>
              <button type="button" className="btn-primary" onClick={() => openAuth('login')}>
                Đăng Nhập Ngay
              </button>
              <Link to="/" className="btn-outline">
                Về Trang Chủ
              </Link>
            </div>
          </div>
        ) : !tokenValid ? (
          <div style={{ textAlign: 'center' }}>
            <div
              style={{
                padding: '16px',
                background: '#fdecea',
                border: '1px solid #f5b7b1',
                borderRadius: '6px',
                color: '#c0392b',
                fontSize: '14px',
                marginBottom: '20px',
                lineHeight: 1.6,
              }}
            >
              {tokenError || 'Liên kết đặt lại mật khẩu không hợp lệ hoặc đã hết hạn.'}
            </div>
            <div style={{ display: 'flex', gap: '12px', justifyContent: 'center', flexWrap: 'wrap' }}>
              <button type="button" className="btn-primary" onClick={() => openAuth('login')}>
                Yêu Cầu Liên Kết Mới
              </button>
              <Link to="/" className="btn-outline">
                Về Trang Chủ
              </Link>
            </div>
          </div>
        ) : (
          <form onSubmit={handleSubmit} style={{ display: 'flex', flexDirection: 'column', gap: '16px' }}>
            <div className="form-group">
              <label htmlFor="reset-new-pw">Mật khẩu mới (&ge; 12 ký tự)</label>
              <div style={{ position: 'relative' }}>
                <input
                  id="reset-new-pw"
                  type={showPass ? 'text' : 'password'}
                  className="form-control"
                  placeholder="Nhập mật khẩu mới chuẩn mạnh"
                  value={newPassword}
                  onChange={(e) => { setNewPassword(e.target.value); setError(''); }}
                  required
                  autoComplete="new-password"
                />
                <button
                  type="button"
                  onClick={() => setShowPass(!showPass)}
                  style={{
                    position: 'absolute',
                    right: '12px',
                    top: '50%',
                    transform: 'translateY(-50%)',
                    background: 'none',
                    border: 'none',
                    fontSize: '12px',
                    color: '#666',
                    cursor: 'pointer',
                  }}
                >
                  {showPass ? 'Ẩn' : 'Hiện'}
                </button>
              </div>
              <div style={{ fontSize: '11px', color: '#c0392b', marginTop: '6px', display: 'flex', flexWrap: 'wrap', gap: '4px 10px' }}>
                <span style={{ color: newPassword.length >= 12 ? '#27ae60' : '#c0392b' }}>✓ &ge; 12 ký tự</span>
                <span style={{ color: /[A-Z]/.test(newPassword) ? '#27ae60' : '#c0392b' }}>✓ Chữ hoa</span>
                <span style={{ color: /[a-z]/.test(newPassword) ? '#27ae60' : '#c0392b' }}>✓ Chữ thường</span>
                <span style={{ color: /\d/.test(newPassword) ? '#27ae60' : '#c0392b' }}>✓ Số</span>
                <span style={{ color: /[^A-Za-z0-9\s]/.test(newPassword) ? '#27ae60' : '#c0392b' }}>✓ Ký tự đặc biệt</span>
                <span
                  style={{
                    color:
                      newPassword &&
                      !/\s/.test(newPassword) &&
                      !/(.)\1{3}/.test(newPassword) &&
                      !SIMPLE_PATTERN_REGEX.test(newPassword) &&
                      !COMMON_LEAKED_PASSWORDS.has(newPassword.toLowerCase())
                        ? '#27ae60'
                        : '#c0392b',
                  }}
                >
                  ✓ Không phổ biến / trùng cũ
                </span>
              </div>
            </div>

            <div className="form-group">
              <label htmlFor="reset-confirm-pw">Xác nhận mật khẩu mới</label>
              <input
                id="reset-confirm-pw"
                type={showPass ? 'text' : 'password'}
                className="form-control"
                placeholder="Nhập lại mật khẩu mới"
                value={confirmPassword}
                onChange={(e) => { setConfirmPassword(e.target.value); setError(''); }}
                required
                autoComplete="new-password"
              />
            </div>

            {error && (
              <p
                style={{
                  fontSize: '13px',
                  color: '#c0392b',
                  background: '#fdecea',
                  border: '1px solid #f5b7b1',
                  padding: '10px 12px',
                  borderRadius: '4px',
                  margin: 0,
                }}
              >
                {error}
              </p>
            )}

            <button type="submit" className="btn-primary" disabled={submitting} style={{ height: '46px' }}>
              {submitting ? 'Đang cập nhật...' : 'Xác Nhận Đặt Lại Mật Khẩu'}
            </button>
          </form>
        )}
      </div>
    </div>
  );
};

export default ResetPasswordPage;
