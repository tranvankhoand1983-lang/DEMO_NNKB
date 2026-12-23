import React, { useState, useEffect } from 'react';
import api from '../../services/api';
import { authValidator } from '../../services/authValidator';
import './AdminLayout.css';

type Tab = 'overview' | 'account' | 'logs' | 'backups';

const SecurityCenter: React.FC = () => {
  const [activeTab, setActiveTab] = useState<Tab>('overview');
  const [overview, setOverview] = useState<any>(null);
  const [logs, setLogs] = useState<any[]>([]);
  const [backups, setBackups] = useState<any[]>([]);
  const [severityFilter, setSeverityFilter] = useState<string>('');
  const [loading, setLoading] = useState(true);
  const [msg, setMsg] = useState<{ type: 'success' | 'error'; text: string } | null>(null);

  // 2FA state
  const [qrData, setQrData] = useState<{ secret: string; qrImageUrl: string } | null>(null);
  const [otpCode, setOtpCode] = useState('');
  const [disablePass, setDisablePass] = useState('');

  // Strong password state
  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [busy, setBusy] = useState(false);

  const fetchAll = async () => {
    try {
      setLoading(true);
      const [ovRes, logRes, bkRes] = await Promise.all([
        api.get('/security/overview'),
        api.get(`/security/logs${severityFilter ? `?severity=${severityFilter}` : ''}`),
        api.get('/security/backups')
      ]);
      setOverview(ovRes.data);
      setLogs(logRes.data);
      setBackups(bkRes.data);
    } catch (err) {
      console.error(err);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    fetchAll();
  }, [severityFilter]);

  const handleTriggerBackup = async () => {
    setBusy(true);
    setMsg(null);
    try {
      const res = await api.post('/security/backups');
      setMsg({ type: 'success', text: `Đã sao lưu thành công: ${res.data.fileName} (${res.data.totalDocuments} bản ghi)` });
      fetchAll();
    } catch (err: any) {
      setMsg({ type: 'error', text: err.response?.data?.message || 'Lỗi khi sao lưu dữ liệu' });
    } finally {
      setBusy(false);
    }
  };

  const handleVerifyBackup = async (fileName: string) => {
    setMsg(null);
    try {
      const res = await api.post('/security/backups/verify', { fileName });
      setMsg({
        type: res.data.valid ? 'success' : 'error',
        text: res.data.valid
          ? `Toàn vẹn 100%! Checksum SHA-256 hợp lệ (${res.data.totalDocuments} bản ghi).`
          : 'Cảnh báo: File sao lưu không khớp chữ ký toàn vẹn SHA-256!'
      });
    } catch (err: any) {
      setMsg({ type: 'error', text: err.response?.data?.message || 'Lỗi kiểm tra file backup' });
    }
  };

  const handleDownloadBackup = async (fileName: string) => {
    setMsg(null);
    try {
      const res = await api.get(`/security/backups/${encodeURIComponent(fileName)}/download`, {
        responseType: 'blob'
      });
      const blob = new Blob([res.data], { type: 'application/json' });
      const url = window.URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = fileName;
      document.body.appendChild(a);
      a.click();
      a.remove();
      window.URL.revokeObjectURL(url);
      setMsg({ type: 'success', text: `Đã tải bản sao lưu ngoại tuyến ${fileName} về máy tính của bạn.` });
    } catch (err: any) {
      setMsg({ type: 'error', text: err.response?.data?.message || 'Không thể tải file sao lưu.' });
    }
  };

  const handleSetup2FA = async () => {
    setBusy(true);
    setMsg(null);
    try {
      const res = await api.post('/security/2fa/setup');
      setQrData({ secret: res.data.secret, qrImageUrl: res.data.qrImageUrl });
    } catch (err: any) {
      setMsg({ type: 'error', text: err.response?.data?.message || 'Không thể tạo mã QR 2FA' });
    } finally {
      setBusy(false);
    }
  };

  const handleEnable2FA = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setMsg(null);
    try {
      const res = await api.post('/security/2fa/enable', { code: otpCode });
      setMsg({ type: 'success', text: res.data.message });
      setQrData(null);
      setOtpCode('');
      fetchAll();
    } catch (err: any) {
      setMsg({ type: 'error', text: err.response?.data?.message || 'Mã 6 số không đúng' });
    } finally {
      setBusy(false);
    }
  };

  const handleDisable2FA = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setMsg(null);
    try {
      const res = await api.post('/security/2fa/disable', { password: disablePass });
      setMsg({ type: 'success', text: res.data.message });
      setDisablePass('');
      fetchAll();
    } catch (err: any) {
      setMsg({ type: 'error', text: err.response?.data?.message || 'Mật khẩu không đúng' });
    } finally {
      setBusy(false);
    }
  };

  const handleStrongPassword = async (e: React.FormEvent) => {
    e.preventDefault();
    setMsg(null);

    const pwCheck = authValidator.validateAdminPassword(newPassword);
    if (!pwCheck.success) {
      setMsg({ type: 'error', text: pwCheck.message || 'Mật khẩu quản trị chưa đạt chuẩn mạnh.' });
      return;
    }
    const simCheck = authValidator.checkPasswordSimilarity(currentPassword, newPassword);
    if (simCheck.tooSimilar) {
      setMsg({ type: 'error', text: simCheck.message });
      return;
    }

    setBusy(true);
    try {
      const res = await api.post('/security/admin-password', { currentPassword, newPassword });
      if (res.data?.token) {
        sessionStorage.setItem('token', res.data.token);
      }
      setMsg({ type: 'success', text: res.data.message });
      setCurrentPassword('');
      setNewPassword('');
      fetchAll();
    } catch (err: any) {
      setMsg({ type: 'error', text: err.response?.data?.message || 'Không thể đổi mật khẩu' });
    } finally {
      setBusy(false);
    }
  };

  const severityColor = (sev: string) => {
    if (sev === 'critical') return '#c0392b';
    if (sev === 'warning') return '#e67e22';
    return '#27ae60';
  };

  return (
    <div className="admin-page">
      <div className="admin-header">
        <div>
          <h2 className="admin-title">Trung tâm Bảo mật & Giám sát Hệ thống</h2>
          <p style={{ color: '#666', fontSize: 13, marginTop: 4 }}>
            Quản lý 2FA Admin, Nhật ký bảo mật & Audit Log (SIEM mini), và Sao lưu dữ liệu định kỳ
          </p>
        </div>
        <button className="btn-outline" onClick={fetchAll} disabled={loading}>
          Làm mới
        </button>
      </div>

      {msg && (
        <div
          style={{
            padding: '12px 16px',
            borderRadius: 8,
            marginBottom: 16,
            background: msg.type === 'success' ? '#eafaf1' : '#fdecea',
            color: msg.type === 'success' ? '#1e8449' : '#c0392b',
            border: `1px solid ${msg.type === 'success' ? '#abebc6' : '#f5b7b1'}`,
            fontWeight: 500
          }}
        >
          {msg.text}
        </div>
      )}

      {/* Tabs */}
      <div style={{ display: 'flex', gap: 8, marginBottom: 20, flexWrap: 'wrap' }}>
        {[
          { id: 'overview', label: 'Tổng quan An toàn' },
          { id: 'account', label: 'Bảo vệ Admin (2FA & Mật khẩu)' },
          { id: 'logs', label: `Nhật ký Bảo mật & Audit (${logs.length})` },
          { id: 'backups', label: `Sao lưu & Phục hồi (${backups.length})` }
        ].map((t) => (
          <button
            key={t.id}
            onClick={() => { setActiveTab(t.id as Tab); setMsg(null); }}
            className={activeTab === t.id ? 'btn-primary' : 'btn-outline'}
            style={{ fontSize: 13, padding: '8px 14px' }}
          >
            {t.label}
          </button>
        ))}
      </div>

      {loading && !overview ? (
        <div className="admin-card" style={{ padding: 32, textAlign: 'center' }}>Đang tải trạng thái bảo mật...</div>
      ) : (
        <>
          {/* TAB 1: OVERVIEW */}
          {activeTab === 'overview' && overview && (
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(260px, 1fr))', gap: 16 }}>
              <div className="admin-card" style={{ padding: 20 }}>
                <h4 style={{ marginBottom: 10 }}>Lớp Phòng Thủ Ứng Dụng (WAF / Code)</h4>
                <ul style={{ listStyle: 'none', padding: 0, margin: 0, lineHeight: 2, fontSize: 13 }}>
                  <li>✔ Helmet Security Headers & HSTS</li>
                  <li>✔ Chống NoSQL Injection (đệ quy)</li>
                  <li>✔ Bộ lọc XSS sâu (deepSanitize)</li>
                  <li>✔ Rate Limiter chống Brute-force & DDoS</li>
                  <li>✔ Phân quyền RBAC & Chống IDOR</li>
                  <li>✔ Cookie JWT HttpOnly + Secure</li>
                  <li>{overview.protections.payosHmacSha256 ? '✔' : '⚠'} PayOS Webhook HMAC-SHA256</li>
                  <li>{overview.protections.googleOAuthAudienceCheck ? '✔' : '⚠'} Google OAuth Audience Check</li>
                </ul>
              </div>

              <div className="admin-card" style={{ padding: 20 }}>
                <h4 style={{ marginBottom: 10 }}>Bảo vệ Tài khoản Quản trị</h4>
                <p style={{ fontSize: 13, marginBottom: 8 }}>Tài khoản: <strong>{overview.adminAccount.email}</strong></p>
                <p style={{ fontSize: 13, marginBottom: 8 }}>
                  Xác thực 2 yếu tố (2FA):{' '}
                  <strong style={{ color: overview.adminAccount.twoFactorEnabled ? '#27ae60' : '#e67e22' }}>
                    {overview.adminAccount.twoFactorEnabled ? 'Đã kích hoạt (An toàn)' : 'Chưa bật (Khuyến nghị bật)'}
                  </strong>
                </p>
                <p style={{ fontSize: 13, marginBottom: 8 }}>
                  Mã hóa mật khẩu Bcrypt:{' '}
                  <strong style={{ color: overview.adminAccount.isPasswordHashed ? '#27ae60' : '#c0392b' }}>
                    {overview.adminAccount.isPasswordHashed ? 'Đã mã hóa Bcrypt' : 'Cần nâng cấp sang mật khẩu mạnh (>=12 ký tự)'}
                  </strong>
                </p>
                <p style={{ fontSize: 13, marginBottom: 12 }}>
                  Chu kỳ đổi mật khẩu ({overview.adminAccount.maxPasswordAgeDays || 30} ngày):{' '}
                  <strong style={{ color: overview.adminAccount.needsPasswordRotation ? '#c0392b' : '#27ae60' }}>
                    {overview.adminAccount.needsPasswordRotation
                      ? `Đã quá hạn (${overview.adminAccount.passwordAgeDays ?? 0} ngày) — cần đổi ngay`
                      : `Còn ${overview.adminAccount.daysUntilRotation ?? 30} ngày (đã dùng ${overview.adminAccount.passwordAgeDays ?? 0}/${overview.adminAccount.maxPasswordAgeDays || 30} ngày)`}
                  </strong>
                </p>
                <button className="btn-primary" style={{ fontSize: 12 }} onClick={() => setActiveTab('account')}>
                  Cấu hình 2FA & Mật khẩu
                </button>
              </div>

              <div className="admin-card" style={{ padding: 20 }}>
                <h4 style={{ marginBottom: 10 }}>Giám sát Sự cố (24h qua)</h4>
                <p style={{ fontSize: 13, marginBottom: 6 }}>Tổng nhật ký lưu trữ: <strong>{overview.monitoring.totalLogs}</strong></p>
                <p style={{ fontSize: 13, marginBottom: 6 }}>
                  Cảnh báo nghiêm trọng (Critical): <strong style={{ color: '#c0392b' }}>{overview.monitoring.critical24h}</strong>
                </p>
                <p style={{ fontSize: 13, marginBottom: 6 }}>
                  Cảnh báo (Warning): <strong style={{ color: '#e67e22' }}>{overview.monitoring.warning24h}</strong>
                </p>
                <p style={{ fontSize: 13, marginBottom: 12 }}>
                  Đăng nhập thất bại: <strong>{overview.monitoring.loginFailed24h}</strong>
                </p>
                <button className="btn-outline" style={{ fontSize: 12 }} onClick={() => setActiveTab('logs')}>
                  Xem Nhật ký Audit Log
                </button>
              </div>

              <div className="admin-card" style={{ padding: 20 }}>
                <h4 style={{ marginBottom: 10 }}>Sao lưu & Phục hồi Dữ liệu</h4>
                <p style={{ fontSize: 13, marginBottom: 6 }}>Số bản sao lưu ngoại tuyến: <strong>{overview.backup.count}</strong></p>
                <p style={{ fontSize: 13, marginBottom: 6 }}>
                  Bản gần nhất: <strong>{overview.backup.lastBackupAt ? new Date(overview.backup.lastBackupAt).toLocaleString('vi-VN') : 'Chưa có'}</strong>
                </p>
                <p style={{ fontSize: 12, color: '#666', marginBottom: 12 }}>Tự động chạy định kỳ mỗi 24h + kiểm tra SHA-256</p>
                <button className="btn-primary" style={{ fontSize: 12 }} onClick={handleTriggerBackup} disabled={busy}>
                  {busy ? 'Đang sao lưu...' : 'Sao lưu ngay'}
                </button>
              </div>
            </div>
          )}

          {/* TAB 2: ADMIN 2FA & STRONG PASSWORD */}
          {activeTab === 'account' && overview && (
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(340px, 1fr))', gap: 20 }}>
              <div className="admin-card" style={{ padding: 24 }}>
                <h3 style={{ marginBottom: 12 }}>Xác thực đa nhân tố (TOTP 2FA)</h3>
                <p style={{ fontSize: 13, color: '#555', marginBottom: 16 }}>
                  Tương thích trực tiếp với ứng dụng <strong>Google Authenticator</strong> hoặc <strong>Microsoft Authenticator</strong> (chuẩn RFC 6238).
                </p>

                {!overview.adminAccount.twoFactorEnabled ? (
                  <>
                    {!qrData ? (
                      <button className="btn-primary" onClick={handleSetup2FA} disabled={busy}>
                        Thiết lập mã QR 2FA
                      </button>
                    ) : (
                      <form onSubmit={handleEnable2FA}>
                        <div style={{ textAlign: 'center', marginBottom: 16 }}>
                          <div style={{ display: 'inline-block', background: '#fff', padding: 10, borderRadius: 10, border: '1px solid #e6e0d4' }}>
                            <img
                              src={qrData.qrImageUrl}
                              alt="QR 2FA"
                              style={{ width: 200, height: 200, display: 'block', imageRendering: 'pixelated' }}
                            />
                          </div>
                          <p style={{ fontSize: 12, color: '#666', marginTop: 10 }}>
                            Hoặc nhập thủ công khóa bí mật (Secret):{' '}
                            <code style={{ userSelect: 'all', background: '#f5f3ee', padding: '2px 6px', borderRadius: 4 }}>
                              {qrData.secret}
                            </code>{' '}
                            <button
                              type="button"
                              className="btn-outline"
                              style={{ fontSize: 11, padding: '2px 8px', marginLeft: 4 }}
                              onClick={() => {
                                navigator.clipboard?.writeText(qrData.secret).then(() => {
                                  setMsg({ type: 'success', text: 'Đã sao chép khóa bí mật 2FA vào bộ nhớ tạm.' });
                                }).catch(() => {});
                              }}
                            >
                              Sao chép
                            </button>
                          </p>
                        </div>
                        <div className="form-group">
                          <label>Nhập mã 6 chữ số từ Authenticator</label>
                          <input
                            type="text"
                            maxLength={6}
                            className="form-control"
                            placeholder="Ví dụ: 123456"
                            value={otpCode}
                            onChange={(e) => setOtpCode(e.target.value.replace(/\D/g, ''))}
                            required
                          />
                        </div>
                        <div style={{ display: 'flex', gap: 10 }}>
                          <button type="submit" className="btn-primary" disabled={busy}>
                            Xác nhận & Bật 2FA
                          </button>
                          <button
                            type="button"
                            className="btn-outline"
                            disabled={busy}
                            onClick={() => { setQrData(null); setOtpCode(''); setMsg(null); }}
                          >
                            Hủy
                          </button>
                        </div>
                      </form>
                    )}
                  </>
                ) : (
                  <form onSubmit={handleDisable2FA}>
                    <p style={{ color: '#27ae60', fontWeight: 600, marginBottom: 12 }}>
                      ✔ Tài khoản quản trị hiện đang được bảo vệ bởi 2FA.
                    </p>
                    <div className="form-group">
                      <label>Nhập mật khẩu hiện tại để tắt 2FA</label>
                      <input
                        type="password"
                        className="form-control"
                        value={disablePass}
                        onChange={(e) => setDisablePass(e.target.value)}
                        required
                      />
                    </div>
                    <button type="submit" className="btn-outline" style={{ color: '#c0392b', borderColor: '#c0392b' }} disabled={busy}>
                      Tắt 2FA
                    </button>
                  </form>
                )}
              </div>

              <div className="admin-card" style={{ padding: 24 }}>
                <h3 style={{ marginBottom: 12 }}>Đổi mật khẩu quản trị chuẩn mạnh</h3>
                <p style={{ fontSize: 13, color: '#555', marginBottom: 16 }}>
                  Yêu cầu: tối thiểu <strong>12 ký tự</strong>, gồm chữ hoa, chữ thường, số và ký tự đặc biệt, không chứa chuỗi đơn giản,{' '}
                  <strong>không được trùng hoặc sát với mật khẩu cũ</strong> (kiểm tra cả lịch sử 5 mật khẩu gần nhất). Tự động mã hóa{' '}
                  <strong>Bcrypt (12 rounds)</strong> và bắt buộc đổi định kỳ mỗi <strong>30 ngày</strong>.
                </p>
                <form onSubmit={handleStrongPassword}>
                  <div className="form-group">
                    <label>Mật khẩu hiện tại</label>
                    <input
                      type="password"
                      className="form-control"
                      value={currentPassword}
                      onChange={(e) => setCurrentPassword(e.target.value)}
                      required
                    />
                  </div>
                  <div className="form-group">
                    <label>Mật khẩu mới (&ge; 12 ký tự)</label>
                    <input
                      type="password"
                      className="form-control"
                      placeholder="Ví dụ: Velmora@Admin2026!"
                      value={newPassword}
                      onChange={(e) => setNewPassword(e.target.value)}
                      required
                    />
                  </div>
                  <button type="submit" className="btn-primary" disabled={busy}>
                    Cập nhật mật khẩu mạnh
                  </button>
                </form>
              </div>
            </div>
          )}

          {/* TAB 3: SECURITY & AUDIT LOGS */}
          {activeTab === 'logs' && (
            <div className="admin-card">
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', padding: '12px 16px', borderBottom: '1px solid #eee' }}>
                <strong>Nhật ký Bảo mật & Hoạt động Quản trị (Tập trung MongoDB)</strong>
                <select
                  className="form-control"
                  style={{ width: 180 }}
                  value={severityFilter}
                  onChange={(e) => setSeverityFilter(e.target.value)}
                >
                  <option value="">Tất cả mức độ</option>
                  <option value="critical">Critical (Nghiêm trọng)</option>
                  <option value="warning">Warning (Cảnh báo)</option>
                  <option value="info">Info (Thông thường)</option>
                </select>
              </div>
              <table className="admin-table">
                <thead>
                  <tr>
                    <th>Thời gian</th>
                    <th>Mức độ</th>
                    <th>Sự kiện</th>
                    <th>Tài khoản / IP</th>
                    <th>Nội dung</th>
                  </tr>
                </thead>
                <tbody>
                  {logs.length === 0 ? (
                    <tr><td colSpan={5} style={{ textAlign: 'center' }}>Chưa có bản ghi nhật ký nào</td></tr>
                  ) : (
                    logs.map((l) => (
                      <tr key={l._id}>
                        <td style={{ fontSize: 12, whiteSpace: 'nowrap' }}>{new Date(l.createdAt).toLocaleString('vi-VN')}</td>
                        <td>
                          <span className="badge" style={{ background: severityColor(l.severity), color: '#fff', padding: '3px 8px', borderRadius: 4, fontSize: 11 }}>
                            {l.severity.toUpperCase()}
                          </span>
                        </td>
                        <td><code style={{ fontSize: 12 }}>{l.eventType}</code></td>
                        <td style={{ fontSize: 12 }}>
                          <div>{l.actorEmail || 'Khách / Ẩn danh'}</div>
                          <div style={{ color: '#888' }}>{l.ip}</div>
                        </td>
                        <td style={{ fontSize: 13 }}>{l.message}</td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          )}

          {/* TAB 4: BACKUPS */}
          {activeTab === 'backups' && (
            <div className="admin-card">
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', padding: '14px 16px', borderBottom: '1px solid #eee' }}>
                <div>
                  <strong>Danh sách Bản sao lưu Ngoại tuyến (Offline Snapshots)</strong>
                  <div style={{ fontSize: 12, color: '#666' }}>
                    Sao lưu toàn bộ 15 collections từ MongoDB Atlas về cục bộ kèm mã kiểm tra toàn vẹn SHA-256 (`npm run backup` / `npm run restore`)
                  </div>
                </div>
                <button className="btn-primary" onClick={handleTriggerBackup} disabled={busy}>
                  {busy ? 'Đang sao lưu...' : '+ Sao lưu ngay'}
                </button>
              </div>
              <table className="admin-table">
                <thead>
                  <tr>
                    <th>Tên file sao lưu</th>
                    <th>Thời gian tạo</th>
                    <th>Nguồn kích hoạt</th>
                    <th>Số bản ghi</th>
                    <th>Dung lượng</th>
                    <th>SHA-256</th>
                    <th>Kiểm tra</th>
                  </tr>
                </thead>
                <tbody>
                  {backups.length === 0 ? (
                    <tr><td colSpan={7} style={{ textAlign: 'center' }}>Chưa có file sao lưu nào</td></tr>
                  ) : (
                    backups.map((b) => (
                      <tr key={b.fileName}>
                        <td><code>{b.fileName}</code></td>
                        <td style={{ fontSize: 12 }}>{new Date(b.createdAt).toLocaleString('vi-VN')}</td>
                        <td>{b.trigger}</td>
                        <td>{b.totalDocuments}</td>
                        <td>{(b.sizeBytes / 1024).toFixed(1)} KB</td>
                        <td><code style={{ fontSize: 11 }}>{b.checksumSha256?.slice(0, 14)}...</code></td>
                        <td>
                          <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                            <button className="btn-icon" onClick={() => handleVerifyBackup(b.fileName)}>
                              Kiểm tra toàn vẹn
                            </button>
                            <button className="btn-icon" onClick={() => handleDownloadBackup(b.fileName)}>
                              Tải về máy
                            </button>
                          </div>
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          )}
        </>
      )}
    </div>
  );
};

export default SecurityCenter;
