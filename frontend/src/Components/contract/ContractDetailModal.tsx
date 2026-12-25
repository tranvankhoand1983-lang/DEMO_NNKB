import React, { useState, useEffect, useRef } from 'react';
import api from '../../services/api';

export interface ContractItem {
  productId: number;
  variantId: number;
  sku: string;
  name: string;
  categoryName: string;
  materialName: string;
  size: string;
  quantity: number;
  unitPrice: number;
  lineTotal: number;
  warrantyMonths: number;
  warrantyTerms: string;
}

export interface ContractSignature {
  role: 'customer' | 'admin';
  actorId: string;
  actorName: string;
  actorEmail: string;
  method: string;
  versionNumber: number;
  contentHashAtSign: string;
  signedAt: string;
  ip?: string;
}

export interface ContractAddendum {
  addendumCode: string;
  type: 'AMENDMENT' | 'CANCELLATION_LIQUIDATION';
  title: string;
  reason: string;
  details: string;
  refundAmount: number;
  createdByEmail?: string;
  createdAt: string;
  parentHashSha256: string;
  addendumHashSha256: string;
}

export interface ContractRecord {
  id: string;
  contractCode: string;
  orderId: string;
  customerId: string;
  customerEmail: string;
  customerName: string;
  status: 'Draft' | 'PendingCustomer' | 'PendingAdmin' | 'Signed' | 'Rejected' | 'Cancelled' | 'Expired';
  currentVersion: number;
  templateVersion: number;
  expiresAt?: string | null;
  createdAt: string;
  sealedAt?: string | null;
  contentHashSha256: string;
  integritySeal: string;
  rejectedReason?: string;
  cancelledReason?: string;
  snapshot: {
    seller: {
      companyName: string;
      address: string;
      phone: string;
      email: string;
      representative: string;
      taxCode: string;
    };
    buyer: {
      fullName: string;
      email: string;
      phone: string;
      address: string;
    };
    order: {
      orderId: string;
      orderDate: string;
      paymentMethod: string;
      paymentStatus: string;
      paymentTransactionId?: string | null;
      paidAt?: string;
      shippingMethod: string;
      shippingFee: number;
      discountCode?: string | null;
      discountAmount: number;
      subtotal: number;
      totalAmount: number;
    };
    items: ContractItem[];
    templateTitle: string;
    preamble: string;
    clauses: { code: string; title: string; body: string }[];
    warrantyPolicySummary: string;
  };
  signatures: ContractSignature[];
  addenda: ContractAddendum[];
}

export const CONTRACT_STATUS_META: Record<string, { label: string; bg: string; color: string }> = {
  Draft: { label: 'Bản dự thảo', bg: '#eef2f7', color: '#475569' },
  PendingCustomer: { label: 'Chờ khách xác nhận', bg: '#fef3c7', color: '#92400e' },
  PendingAdmin: { label: 'Chờ VELMORA ký', bg: '#dbeafe', color: '#1e40af' },
  Signed: { label: 'Đã hoàn tất (Đã niêm phong)', bg: '#dcfce7', color: '#166534' },
  Rejected: { label: 'Khách từ chối', bg: '#fee2e2', color: '#991b1b' },
  Cancelled: { label: 'Đã hủy', bg: '#f3f4f6', color: '#6b7280' },
  Expired: { label: 'Hết hạn xác nhận', bg: '#ffedd5', color: '#9a3412' },
};

const METHOD_LABELS: Record<string, string> = {
  EMAIL_OTP: 'Xác nhận điện tử qua Tài khoản + OTP Email',
  ADMIN_2FA_TOTP: 'Quản trị viên xác thực 2FA (TOTP)',
  ADMIN_REAUTH_PASSWORD: 'Quản trị viên xác thực lại mật khẩu',
};

const formatVnd = (n: number) => `${Math.round(Number(n || 0)).toLocaleString('vi-VN')}₫`;
const formatDateTime = (s?: string | null) => (s ? new Date(s).toLocaleString('vi-VN') : '—');

interface Props {
  contract: ContractRecord;
  mode: 'customer' | 'admin';
  onClose: () => void;
  onUpdated: (updated: ContractRecord) => void;
}

const ContractDetailModal: React.FC<Props> = ({ contract, mode, onClose, onUpdated }) => {
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState<{ type: 'success' | 'error' | 'info'; text: string } | null>(null);
  const lockRef = useRef(false);

  // Customer OTP sign state
  const [consent, setConsent] = useState(false);
  const [otpSent, setOtpSent] = useState(false);
  const [otpCooldown, setOtpCooldown] = useState(0);
  const [customerOtp, setCustomerOtp] = useState('');
  const [showRejectBox, setShowRejectBox] = useState(false);
  const [rejectReason, setRejectReason] = useState('');

  // Admin sign / reissue / cancel / addendum state
  const [adminOtp, setAdminOtp] = useState('');
  const [adminPassword, setAdminPassword] = useState('');
  const [adminAuthMode, setAdminAuthMode] = useState<'password' | '2fa'>('password');
  const [showReissueBox, setShowReissueBox] = useState(false);
  const [reissuePhone, setReissuePhone] = useState(contract.snapshot?.buyer?.phone || '');
  const [reissueAddress, setReissueAddress] = useState(contract.snapshot?.buyer?.address || '');
  const [reissueNote, setReissueNote] = useState('');
  const [showCancelBox, setShowCancelBox] = useState(false);
  const [cancelReason, setCancelReason] = useState('');
  const [showAddendumBox, setShowAddendumBox] = useState(false);
  const [addendumType, setAddendumType] = useState<'AMENDMENT' | 'CANCELLATION_LIQUIDATION'>('AMENDMENT');
  const [addendumTitle, setAddendumTitle] = useState('');
  const [addendumReason, setAddendumReason] = useState('');
  const [addendumDetails, setAddendumDetails] = useState('');
  const [addendumRefund, setAddendumRefund] = useState('0');

  // Verify & Audit logs state
  const [verifyResult, setVerifyResult] = useState<any>(null);
  const [showAudit, setShowAudit] = useState(false);
  const [auditData, setAuditData] = useState<any>(null);

  useEffect(() => {
    setVerifyResult(null);
    setShowAudit(false);
    setAuditData(null);
  }, [contract.id, contract.currentVersion, contract.status]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  useEffect(() => {
    if (otpCooldown <= 0) return;
    const t = setInterval(() => setOtpCooldown((c) => Math.max(0, c - 1)), 1000);
    return () => clearInterval(t);
  }, [otpCooldown]);

  const runAction = async (fn: () => Promise<void>) => {
    if (lockRef.current || busy) return;
    lockRef.current = true;
    setBusy(true);
    setFeedback(null);
    try {
      await fn();
    } catch (err: any) {
      const data = err?.response?.data;
      if (data?.requiresAdmin2FA) setAdminAuthMode('2fa');
      if (data?.requiresAdminPassword) setAdminAuthMode('password');
      setFeedback({ type: 'error', text: data?.message || 'Thao tác không thành công. Vui lòng thử lại.' });
    } finally {
      setBusy(false);
      lockRef.current = false;
    }
  };

  const handleDownloadPdf = () =>
    runAction(async () => {
      const res = await api.get(`/contracts/${contract.id}/pdf`, { responseType: 'blob' });
      const blob = new Blob([res.data], { type: 'application/pdf' });
      const url = window.URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `VELMORA-${contract.contractCode}.pdf`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      window.URL.revokeObjectURL(url);
      setFeedback({ type: 'success', text: `Đã tải tệp PDF hợp đồng ${contract.contractCode}.` });
    });

  const handleVerifyIntegrity = () =>
    runAction(async () => {
      const res = await api.get(`/contracts/${contract.id}/verify`);
      setVerifyResult(res.data);
    });

  const handleToggleAudit = () =>
    runAction(async () => {
      if (showAudit) {
        setShowAudit(false);
        return;
      }
      const res = await api.get(`/contracts/${contract.id}/audit-logs`);
      setAuditData(res.data);
      setShowAudit(true);
    });

  const handleRequestOtp = () =>
    runAction(async () => {
      const res = await api.post(`/contracts/${contract.id}/request-otp`);
      setOtpSent(true);
      setOtpCooldown(60);
      setFeedback({ type: 'success', text: res.data?.message || 'Đã gửi mã OTP 6 chữ số tới email của bạn.' });
    });

  const handleCustomerSign = () =>
    runAction(async () => {
      if (!consent) {
        setFeedback({ type: 'error', text: 'Vui lòng đánh dấu đồng ý toàn bộ điều khoản hợp đồng trước khi ký.' });
        return;
      }
      if (!/^\d{6}$/.test(customerOtp.trim())) {
        setFeedback({ type: 'error', text: 'Vui lòng nhập đủ 6 chữ số mã OTP từ email.' });
        return;
      }
      const res = await api.post(`/contracts/${contract.id}/customer-sign`, {
        otpCode: customerOtp.trim(),
        consentAccepted: true,
        expectedVersion: contract.currentVersion,
      });
      setFeedback({ type: 'success', text: res.data?.message || 'Xác nhận hợp đồng thành công!' });
      if (res.data?.contract) onUpdated(res.data.contract);
    });

  const handleCustomerReject = () =>
    runAction(async () => {
      if (rejectReason.trim().length < 5) {
        setFeedback({ type: 'error', text: 'Vui lòng nhập lý do từ chối tối thiểu 5 ký tự.' });
        return;
      }
      const res = await api.post(`/contracts/${contract.id}/reject`, { reason: rejectReason.trim() });
      setShowRejectBox(false);
      setFeedback({ type: 'info', text: res.data?.message || 'Đã gửi yêu cầu từ chối hợp đồng.' });
      if (res.data?.contract) onUpdated(res.data.contract);
    });

  const handleAdminSign = () =>
    runAction(async () => {
      const payload: any = { expectedVersion: contract.currentVersion };
      if (adminAuthMode === '2fa') {
        if (!/^\d{6}$/.test(adminOtp.trim())) {
          setFeedback({ type: 'error', text: 'Vui lòng nhập mã 2FA gồm 6 chữ số từ ứng dụng Authenticator.' });
          return;
        }
        payload.otpCode = adminOtp.trim();
      } else {
        if (!adminPassword) {
          setFeedback({ type: 'error', text: 'Vui lòng nhập mật khẩu quản trị để xác thực ký.' });
          return;
        }
        payload.confirmPassword = adminPassword;
      }
      const res = await api.post(`/contracts/${contract.id}/admin-sign`, payload);
      setAdminOtp('');
      setAdminPassword('');
      setFeedback({ type: 'success', text: res.data?.message || 'Đã ký và niêm phong hợp đồng!' });
      if (res.data?.contract) onUpdated(res.data.contract);
    });

  const handleAdminReissue = () =>
    runAction(async () => {
      const cleanPhone = reissuePhone.trim();
      if (cleanPhone && !/^\d{10}$/.test(cleanPhone)) {
        setFeedback({ type: 'error', text: 'Số điện thoại cập nhật phải gồm đúng 10 chữ số.' });
        return;
      }
      const res = await api.post(`/contracts/${contract.id}/reissue`, {
        buyerPhone: cleanPhone,
        buyerAddress: reissueAddress.trim(),
        note: reissueNote.trim(),
      });
      setShowReissueBox(false);
      setFeedback({ type: 'success', text: res.data?.message || 'Đã phát hành phiên bản hợp đồng mới.' });
      if (res.data?.contract) onUpdated(res.data.contract);
    });

  const handleAdminCancel = () =>
    runAction(async () => {
      if (cancelReason.trim().length < 5) {
        setFeedback({ type: 'error', text: 'Vui lòng nhập lý do hủy tối thiểu 5 ký tự.' });
        return;
      }
      const res = await api.post(`/contracts/${contract.id}/cancel`, { reason: cancelReason.trim() });
      setShowCancelBox(false);
      setFeedback({ type: 'info', text: res.data?.message || 'Đã hủy hợp đồng.' });
      if (res.data?.contract) onUpdated(res.data.contract);
    });

  const handleCreateAddendum = () =>
    runAction(async () => {
      if (addendumTitle.trim().length < 4 || addendumReason.trim().length < 5) {
        setFeedback({ type: 'error', text: 'Vui lòng nhập đầy đủ tiêu đề và lý do lập phụ lục.' });
        return;
      }
      const res = await api.post(`/contracts/${contract.id}/addenda`, {
        type: addendumType,
        title: addendumTitle.trim(),
        reason: addendumReason.trim(),
        details: addendumDetails.trim(),
        refundAmount: Number(addendumRefund || 0),
      });
      setShowAddendumBox(false);
      setAddendumTitle('');
      setAddendumReason('');
      setAddendumDetails('');
      setAddendumRefund('0');
      setFeedback({ type: 'success', text: res.data?.message || 'Đã lập phụ lục mới.' });
      if (res.data?.contract) onUpdated(res.data.contract);
    });

  const stMeta = CONTRACT_STATUS_META[contract.status] || { label: contract.status, bg: '#eee', color: '#333' };
  const snap = contract.snapshot;
  const custSig = (contract.signatures || []).find((s) => s.role === 'customer');
  const admSig = (contract.signatures || []).find((s) => s.role === 'admin');

  return (
    <div
      style={{
        position: 'fixed',
        inset: 0,
        zIndex: 1300,
        background: 'rgba(20, 19, 17, 0.65)',
        display: 'flex',
        justifyContent: 'center',
        alignItems: 'center',
        padding: '16px',
      }}
      onClick={onClose}
    >
      <div
        role="dialog"
        aria-modal="true"
        onClick={(e) => e.stopPropagation()}
        style={{
          background: '#fff',
          width: '100%',
          maxWidth: '920px',
          maxHeight: '92vh',
          borderRadius: '10px',
          display: 'flex',
          flexDirection: 'column',
          overflow: 'hidden',
          boxShadow: '0 24px 64px rgba(0,0,0,0.35)',
        }}
      >
        {/* Top bar */}
        <div
          style={{
            padding: '16px 24px',
            background: '#1c1b19',
            color: '#f5ecd8',
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'center',
            gap: '12px',
            flexWrap: 'wrap',
          }}
        >
          <div>
            <div style={{ fontSize: '11px', letterSpacing: '2px', color: '#c9a96e', textTransform: 'uppercase' }}>
              VELMORA E-CONTRACT • PHIÊN BẢN v{contract.currentVersion}
            </div>
            <div style={{ fontSize: '18px', fontWeight: 600, marginTop: '2px' }}>
              Hợp đồng {contract.contractCode} — Đơn hàng {contract.orderId}
            </div>
          </div>
          <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
            <span style={{ padding: '4px 12px', borderRadius: '999px', fontSize: '12px', fontWeight: 600, background: stMeta.bg, color: stMeta.color }}>
              {stMeta.label}
            </span>
            <button
              type="button"
              onClick={onClose}
              aria-label="Đóng"
              style={{
                background: 'rgba(255,255,255,0.12)',
                color: '#fff',
                border: 'none',
                borderRadius: '6px',
                width: '32px',
                height: '32px',
                fontSize: '18px',
                cursor: 'pointer',
              }}
            >
              ×
            </button>
          </div>
        </div>

        {/* Scrollable body */}
        <div style={{ padding: '24px', overflowY: 'auto', flex: 1, color: '#1c1b19', fontSize: '14px', lineHeight: 1.6 }}>
          {/* Toolbar */}
          <div style={{ display: 'flex', gap: '10px', flexWrap: 'wrap', marginBottom: '18px' }}>
            <button type="button" className="btn-primary" style={{ padding: '8px 16px', fontSize: '13px' }} disabled={busy} onClick={handleDownloadPdf}>
              ⬇ Tải Hợp Đồng PDF
            </button>
            <button type="button" className="btn-outline" style={{ padding: '8px 16px', fontSize: '13px' }} disabled={busy} onClick={handleVerifyIntegrity}>
              🛡 Kiểm tra toàn vẹn (SHA-256 + HMAC)
            </button>
            <button type="button" className="btn-outline" style={{ padding: '8px 16px', fontSize: '13px' }} disabled={busy} onClick={handleToggleAudit}>
              📋 {showAudit ? 'Ẩn nhật ký kiểm toán' : 'Xem nhật ký kiểm toán'}
            </button>
          </div>

          {feedback && (
            <div
              style={{
                padding: '12px 14px',
                borderRadius: '6px',
                marginBottom: '16px',
                fontSize: '13px',
                background: feedback.type === 'error' ? '#fef2f2' : feedback.type === 'success' ? '#ecfdf5' : '#eff6ff',
                color: feedback.type === 'error' ? '#991b1b' : feedback.type === 'success' ? '#065f46' : '#1e40af',
                border: `1px solid ${feedback.type === 'error' ? '#fecaca' : feedback.type === 'success' ? '#a7f3d0' : '#bfdbfe'}`,
              }}
            >
              {feedback.text}
            </div>
          )}

          {/* Verify result panel */}
          {verifyResult && (
            <div
              style={{
                padding: '14px 16px',
                borderRadius: '8px',
                marginBottom: '18px',
                background: verifyResult.valid ? '#ecfdf5' : '#fef2f2',
                border: `1px solid ${verifyResult.valid ? '#6ee7b7' : '#fca5a5'}`,
                fontSize: '13px',
              }}
            >
              <div style={{ fontWeight: 700, color: verifyResult.valid ? '#065f46' : '#991b1b', marginBottom: '6px' }}>
                {verifyResult.valid
                  ? '✓ KẾT QUẢ KIỂM TRA TOÀN VẸN: HỢP LỆ — CHƯA BỊ CHỈNH SỬA'
                  : '⚠ CẢNH BÁO NGHIÊM TRỌNG: PHÁT HIỆN SAI LỆCH TOÀN VẸN DỮ LIỆU!'}
              </div>
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))', gap: '6px', marginBottom: '8px' }}>
                <span>{verifyResult.checks?.contentHashValid ? '✓' : '✗'} Mã băm SHA-256 nội dung</span>
                <span>{verifyResult.checks?.integritySealValid ? '✓' : '✗'} Niêm phong HMAC ngoài DB</span>
                <span>{verifyResult.checks?.addendaValid ? '✓' : '✗'} Toàn vẹn Phụ lục</span>
                <span>{verifyResult.checks?.auditChainValid ? '✓' : '✗'} Chuỗi Hash-Chain Nhật ký ({verifyResult.auditLogCount} bản ghi)</span>
              </div>
              <div style={{ fontSize: '11px', color: '#444', wordBreak: 'break-all' }}>
                <strong>SHA-256:</strong> <code>{verifyResult.computedHashSha256}</code>
              </div>
            </div>
          )}

          {/* Legal Document Preview */}
          <div style={{ border: '1px solid #e4dacb', borderRadius: '8px', padding: '24px', background: '#fffdf9' }}>
            <div style={{ textAlign: 'center', marginBottom: '18px' }}>
              <div style={{ fontWeight: 700, fontSize: '13px' }}>CỘNG HÒA XÃ HỘI CHỦ NGHĨA VIỆT NAM</div>
              <div style={{ fontSize: '12px', color: '#555' }}>Độc lập - Tự do - Hạnh phúc</div>
              <hr style={{ width: '120px', border: 'none', borderTop: '1px solid #c9a96e', margin: '8px auto 14px' }} />
              <h3 style={{ fontSize: '18px', fontWeight: 700, margin: 0, textTransform: 'uppercase' }}>
                {snap.templateTitle || 'HỢP ĐỒNG MUA BÁN TRANG SỨC ĐIỆN TỬ'}
              </h3>
              <div style={{ fontSize: '12px', color: '#666', marginTop: '6px' }}>
                Số: <strong>{contract.contractCode}</strong> • Đơn hàng: <strong>{contract.orderId}</strong> • Ngày lập: {formatDateTime(contract.createdAt)}
              </div>
              {contract.expiresAt && contract.status === 'PendingCustomer' && (
                <div style={{ fontSize: '12px', color: '#92400e', marginTop: '4px' }}>
                  Thời hạn xác nhận phía khách hàng đến: <strong>{formatDateTime(contract.expiresAt)}</strong>
                </div>
              )}
            </div>

            {snap.preamble && <p style={{ fontSize: '13px', color: '#444', marginBottom: '16px', textAlign: 'justify' }}>{snap.preamble}</p>}

            {/* Two parties */}
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(260px, 1fr))', gap: '16px', marginBottom: '18px' }}>
              <div style={{ background: '#faf7f2', border: '1px solid #ece3d5', borderRadius: '6px', padding: '12px 14px', fontSize: '13px' }}>
                <div style={{ fontWeight: 700, color: '#7a5610', marginBottom: '6px' }}>BÊN BÁN (BÊN A)</div>
                <div><strong>{snap.seller.companyName}</strong></div>
                <div>Địa chỉ: {snap.seller.address}</div>
                <div>Điện thoại: {snap.seller.phone} | Email: {snap.seller.email}</div>
                <div>Đại diện: {snap.seller.representative}</div>
              </div>
              <div style={{ background: '#faf7f2', border: '1px solid #ece3d5', borderRadius: '6px', padding: '12px 14px', fontSize: '13px' }}>
                <div style={{ fontWeight: 700, color: '#7a5610', marginBottom: '6px' }}>BÊN MUA (BÊN B)</div>
                <div><strong>{snap.buyer.fullName}</strong></div>
                <div>Email tài khoản: {snap.buyer.email}</div>
                <div>Số điện thoại: {snap.buyer.phone || '—'}</div>
                <div>Địa chỉ giao nhận: {snap.buyer.address || '—'}</div>
              </div>
            </div>

            {/* Items table */}
            <h4 style={{ fontSize: '14px', color: '#7a5610', borderBottom: '1px solid #e4dacb', paddingBottom: '4px', marginBottom: '10px' }}>
              CHI TIẾT SẢN PHẨM & THANH TOÁN ĐÃ XÁC MINH
            </h4>
            <div style={{ overflowX: 'auto' }}>
              <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '13px', marginBottom: '12px' }}>
                <thead>
                  <tr style={{ background: '#f5efe4', textAlign: 'left' }}>
                    <th style={{ padding: '8px' }}>Sản phẩm / SKU</th>
                    <th style={{ padding: '8px' }}>Chất liệu & Size</th>
                    <th style={{ padding: '8px', textAlign: 'center' }}>SL</th>
                    <th style={{ padding: '8px', textAlign: 'right' }}>Đơn giá</th>
                    <th style={{ padding: '8px', textAlign: 'right' }}>Thành tiền</th>
                  </tr>
                </thead>
                <tbody>
                  {(snap.items || []).map((it, idx) => (
                    <tr key={idx} style={{ borderBottom: '1px solid #eee' }}>
                      <td style={{ padding: '8px' }}>
                        <strong>{it.name}</strong>
                        <div style={{ fontSize: '11px', color: '#666' }}>SKU: {it.sku || '—'} • BH: {it.warrantyMonths} tháng</div>
                      </td>
                      <td style={{ padding: '8px' }}>
                        {it.materialName || '—'} {it.size ? `(${it.size})` : ''}
                      </td>
                      <td style={{ padding: '8px', textAlign: 'center' }}>{it.quantity}</td>
                      <td style={{ padding: '8px', textAlign: 'right' }}>{formatVnd(it.unitPrice)}</td>
                      <td style={{ padding: '8px', textAlign: 'right', fontWeight: 600 }}>{formatVnd(it.lineTotal)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            <div style={{ textAlign: 'right', fontSize: '13px', marginBottom: '16px' }}>
              <div>Tạm tính: {formatVnd(snap.order.subtotal)}</div>
              <div>Phí vận chuyển: {formatVnd(snap.order.shippingFee)}</div>
              {snap.order.discountAmount > 0 && (
                <div>Giảm giá ({snap.order.discountCode || 'Ưu đãi'}): -{formatVnd(snap.order.discountAmount)}</div>
              )}
              <div style={{ fontSize: '16px', fontWeight: 700, color: '#7a5610', marginTop: '4px' }}>
                Tổng đã thanh toán: {formatVnd(snap.order.totalAmount)}
              </div>
              <div style={{ fontSize: '12px', color: '#555' }}>
                Phương thức: {String(snap.order.paymentMethod || '').toUpperCase()} • Trạng thái: {snap.order.paymentStatus} • Thanh toán lúc: {formatDateTime(snap.order.paidAt)}
              </div>
            </div>

            {/* Clauses */}
            <h4 style={{ fontSize: '14px', color: '#7a5610', borderBottom: '1px solid #e4dacb', paddingBottom: '4px', marginBottom: '10px' }}>
              ĐIỀU KHOẢN THỎA THUẬN & CHÍNH SÁCH BẢO HÀNH
            </h4>
            {(snap.clauses || []).map((cl, idx) => (
              <div key={idx} style={{ marginBottom: '10px', fontSize: '13px' }}>
                <div style={{ fontWeight: 700 }}>{cl.title}</div>
                <div style={{ color: '#444', textAlign: 'justify' }}>{cl.body}</div>
              </div>
            ))}

            {/* Signatures */}
            <h4 style={{ fontSize: '14px', color: '#7a5610', borderBottom: '1px solid #e4dacb', paddingBottom: '4px', marginTop: '18px', marginBottom: '12px' }}>
              BẰNG CHỨNG XÁC NHẬN ĐIỆN TỬ HAI BÊN
            </h4>
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(260px, 1fr))', gap: '14px' }}>
              <div style={{ border: '1px dashed #c9a96e', borderRadius: '6px', padding: '12px', background: custSig ? '#f0fdf4' : '#fafafa', fontSize: '12.5px' }}>
                <div style={{ fontWeight: 700, marginBottom: '4px' }}>Bên Mua (Khách hàng)</div>
                {custSig ? (
                  <>
                    <div style={{ color: '#166534', fontWeight: 600 }}>✓ Đã xác nhận: {custSig.actorName}</div>
                    <div>Email: {custSig.actorEmail}</div>
                    <div>Thời gian: {formatDateTime(custSig.signedAt)} (v{custSig.versionNumber})</div>
                    <div>Phương thức: {METHOD_LABELS[custSig.method] || custSig.method}</div>
                  </>
                ) : (
                  <div style={{ color: '#888' }}>Chưa xác nhận</div>
                )}
              </div>
              <div style={{ border: '1px dashed #c9a96e', borderRadius: '6px', padding: '12px', background: admSig ? '#f0fdf4' : '#fafafa', fontSize: '12.5px' }}>
                <div style={{ fontWeight: 700, marginBottom: '4px' }}>Bên Bán (Đại diện VELMORA)</div>
                {admSig ? (
                  <>
                    <div style={{ color: '#166534', fontWeight: 600 }}>✓ Đã xác nhận: {admSig.actorName}</div>
                    <div>Email: {admSig.actorEmail}</div>
                    <div>Thời gian: {formatDateTime(admSig.signedAt)} (v{admSig.versionNumber})</div>
                    <div>Phương thức: {METHOD_LABELS[admSig.method] || admSig.method}</div>
                  </>
                ) : (
                  <div style={{ color: '#888' }}>Chưa xác nhận</div>
                )}
              </div>
            </div>

            {/* Rejected / Cancelled Notes */}
            {contract.rejectedReason && (
              <div style={{ marginTop: '12px', padding: '10px 12px', background: '#fef2f2', border: '1px solid #fecaca', borderRadius: '6px', fontSize: '12.5px', color: '#991b1b' }}>
                <strong>Lý do khách từ chối:</strong> {contract.rejectedReason}
              </div>
            )}
            {contract.cancelledReason && (
              <div style={{ marginTop: '12px', padding: '10px 12px', background: '#f3f4f6', border: '1px solid #d1d5db', borderRadius: '6px', fontSize: '12.5px', color: '#4b5563' }}>
                <strong>Lý do hủy hợp đồng:</strong> {contract.cancelledReason}
              </div>
            )}

            {/* Addenda */}
            {contract.addenda && contract.addenda.length > 0 && (
              <div style={{ marginTop: '18px' }}>
                <h4 style={{ fontSize: '14px', color: '#7a5610', borderBottom: '1px solid #e4dacb', paddingBottom: '4px', marginBottom: '10px' }}>
                  PHỤ LỤC ĐIỀU CHỈNH / THANH LÝ ({contract.addenda.length})
                </h4>
                {contract.addenda.map((ad) => (
                  <div key={ad.addendumCode} style={{ padding: '10px 12px', border: '1px solid #e4dacb', borderRadius: '6px', marginBottom: '8px', background: '#faf7f2', fontSize: '12.5px' }}>
                    <div style={{ fontWeight: 700 }}>[{ad.addendumCode}] {ad.title}</div>
                    <div>Lý do: {ad.reason}</div>
                    {ad.details && <div>Nội dung: {ad.details}</div>}
                    {ad.refundAmount > 0 && <div>Số tiền hoàn: <strong>{formatVnd(ad.refundAmount)}</strong></div>}
                    <div style={{ fontSize: '11px', color: '#666', marginTop: '4px', wordBreak: 'break-all' }}>
                      Người lập: {ad.createdByEmail || 'Hệ thống'} lúc {formatDateTime(ad.createdAt)} • SHA-256: <code>{ad.addendumHashSha256}</code>
                    </div>
                  </div>
                ))}
              </div>
            )}

            {/* Integrity Hash Footnote */}
            <div style={{ marginTop: '16px', padding: '10px 12px', background: '#f8f5ef', borderRadius: '6px', fontSize: '11.5px', color: '#555', wordBreak: 'break-all' }}>
              <div><strong>Dấu vân tay toàn vẹn nội dung (SHA-256):</strong> <code>{contract.contentHashSha256}</code></div>
              <div style={{ marginTop: '2px' }}><em>Hình thức: Xác nhận điện tử nâng cao có niêm phong mã hóa (không thay thế chữ ký số CA công cộng).</em></div>
            </div>
          </div>

          {/* CUSTOMER SIGNING PANEL */}
          {mode === 'customer' && contract.status === 'PendingCustomer' && (
            <div style={{ marginTop: '20px', padding: '18px', borderRadius: '8px', border: '1px solid #c9a96e', background: '#fdfaf4' }}>
              <h4 style={{ margin: '0 0 10px', fontSize: '15px', color: '#1c1b19' }}>Xác nhận Hợp đồng điện tử phía Khách hàng</h4>
              <label style={{ display: 'flex', alignItems: 'flex-start', gap: '8px', fontSize: '13px', cursor: 'pointer', marginBottom: '12px' }}>
                <input type="checkbox" checked={consent} onChange={(e) => setConsent(e.target.checked)} style={{ marginTop: '3px' }} />
                <span>Tôi xác nhận đã đọc kỹ, kiểm tra chính xác thông tin sản phẩm, giá trị giao dịch và đồng ý toàn bộ điều khoản của Hợp đồng {contract.contractCode} (v{contract.currentVersion}).</span>
              </label>

              <div style={{ display: 'flex', gap: '10px', flexWrap: 'wrap', alignItems: 'center', marginBottom: '12px' }}>
                <button
                  type="button"
                  className="btn-outline"
                  disabled={busy || otpCooldown > 0}
                  onClick={handleRequestOtp}
                  style={{ padding: '8px 14px', fontSize: '13px' }}
                >
                  {otpCooldown > 0 ? `Gửi lại OTP sau ${otpCooldown}s` : otpSent ? 'Gửi lại mã OTP qua Email' : 'Bước 1: Gửi mã OTP tới Email'}
                </button>
                <input
                  type="text"
                  inputMode="numeric"
                  maxLength={6}
                  placeholder="Nhập 6 số OTP từ email"
                  value={customerOtp}
                  onChange={(e) => setCustomerOtp(e.target.value.replace(/\D/g, '').slice(0, 6))}
                  className="form-control"
                  style={{ width: '250px', padding: '8px 12px', fontSize: '14px', letterSpacing: '1.5px' }}
                />
                <button
                  type="button"
                  className="btn-primary"
                  disabled={busy || !consent || customerOtp.length !== 6}
                  onClick={handleCustomerSign}
                  style={{ padding: '9px 18px', fontSize: '13px' }}
                >
                  {busy ? 'Đang xử lý...' : 'Bước 2: Xác nhận ký Hợp đồng'}
                </button>
              </div>

              <div>
                <button
                  type="button"
                  onClick={() => setShowRejectBox(!showRejectBox)}
                  style={{ background: 'none', border: 'none', color: '#b91c1c', textDecoration: 'underline', fontSize: '12.5px', cursor: 'pointer', padding: 0 }}
                >
                  Phát hiện sai thông tin? Từ chối & yêu cầu cửa hàng chỉnh sửa
                </button>
                {showRejectBox && (
                  <div style={{ marginTop: '10px', display: 'flex', gap: '8px', flexWrap: 'wrap' }}>
                    <input
                      type="text"
                      className="form-control"
                      placeholder="Nhập lý do từ chối (VD: sai địa chỉ giao hàng)..."
                      value={rejectReason}
                      onChange={(e) => setRejectReason(e.target.value)}
                      style={{ flex: 1, minWidth: '240px' }}
                    />
                    <button type="button" className="btn-outline" style={{ color: '#b91c1c', borderColor: '#b91c1c', padding: '8px 14px', fontSize: '13px' }} disabled={busy} onClick={handleCustomerReject}>
                      Gửi từ chối
                    </button>
                  </div>
                )}
              </div>
            </div>
          )}

          {/* ADMIN ACTIONS PANEL */}
          {mode === 'admin' && (
            <div style={{ marginTop: '20px', padding: '18px', borderRadius: '8px', border: '1px solid #d6cbb8', background: '#faf8f4' }}>
              <h4 style={{ margin: '0 0 12px', fontSize: '15px' }}>Thao tác Quản trị viên (VELMORA)</h4>

              {contract.status === 'PendingAdmin' && (
                <div style={{ marginBottom: '14px', padding: '12px', background: '#fff', border: '1px solid #bfdbfe', borderRadius: '6px' }}>
                  <div style={{ fontWeight: 600, fontSize: '13px', marginBottom: '8px', color: '#1e40af' }}>
                    Khách hàng đã ký OTP — Xác thực lại để ký đại diện VELMORA & khóa niêm phong:
                  </div>
                  <div style={{ display: 'flex', gap: '10px', flexWrap: 'wrap', alignItems: 'center', marginBottom: '8px' }}>
                    <label style={{ fontSize: '12.5px', cursor: 'pointer' }}>
                      <input type="radio" checked={adminAuthMode === 'password'} onChange={() => setAdminAuthMode('password')} /> Mật khẩu Admin
                    </label>
                    <label style={{ fontSize: '12.5px', cursor: 'pointer' }}>
                      <input type="radio" checked={adminAuthMode === '2fa'} onChange={() => setAdminAuthMode('2fa')} /> Mã 2FA Authenticator
                    </label>
                  </div>
                  <div style={{ display: 'flex', gap: '10px', flexWrap: 'wrap' }}>
                    {adminAuthMode === '2fa' ? (
                      <input
                        type="text"
                        inputMode="numeric"
                        maxLength={6}
                        className="form-control"
                        placeholder="Nhập 6 số 2FA Authenticator"
                        value={adminOtp}
                        onChange={(e) => setAdminOtp(e.target.value.replace(/\D/g, '').slice(0, 6))}
                        style={{ width: '240px' }}
                      />
                    ) : (
                      <input
                        type="password"
                        className="form-control"
                        placeholder="Nhập mật khẩu quản trị hiện tại"
                        value={adminPassword}
                        onChange={(e) => setAdminPassword(e.target.value)}
                        style={{ width: '260px' }}
                      />
                    )}
                    <button type="button" className="btn-primary" disabled={busy} onClick={handleAdminSign} style={{ padding: '8px 18px', fontSize: '13px' }}>
                      {busy ? 'Đang ký...' : '✓ Ký đại diện VELMORA & Niêm phong'}
                    </button>
                  </div>
                </div>
              )}

              {contract.status === 'Signed' && (
                <div style={{ marginBottom: '12px' }}>
                  <div style={{ fontSize: '13px', color: '#166534', fontWeight: 600, marginBottom: '8px' }}>
                    🔒 Hợp đồng đã hoàn tất ký 2 bên — Bản gốc bị khóa bất biến, chỉ cho phép lập Phụ lục.
                  </div>
                  <button type="button" className="btn-outline" style={{ padding: '7px 14px', fontSize: '13px' }} onClick={() => setShowAddendumBox(!showAddendumBox)}>
                    + Lập Phụ lục điều chỉnh / thanh lý
                  </button>
                  {showAddendumBox && (
                    <div style={{ marginTop: '10px', padding: '12px', background: '#fff', border: '1px solid #e4dacb', borderRadius: '6px', display: 'grid', gap: '8px' }}>
                      <select className="form-control" value={addendumType} onChange={(e) => setAddendumType(e.target.value as any)}>
                        <option value="AMENDMENT">Phụ lục điều chỉnh thông tin</option>
                        <option value="CANCELLATION_LIQUIDATION">Phụ lục thanh lý / hoàn tiền</option>
                      </select>
                      <input className="form-control" placeholder="Tiêu đề phụ lục *" value={addendumTitle} onChange={(e) => setAddendumTitle(e.target.value)} />
                      <input className="form-control" placeholder="Lý do lập phụ lục *" value={addendumReason} onChange={(e) => setAddendumReason(e.target.value)} />
                      <textarea className="form-control" rows={2} placeholder="Chi tiết nội dung phụ lục..." value={addendumDetails} onChange={(e) => setAddendumDetails(e.target.value)} />
                      {addendumType === 'CANCELLATION_LIQUIDATION' && (
                        <input type="number" min={0} className="form-control" placeholder="Số tiền hoàn (VNĐ)" value={addendumRefund} onChange={(e) => setAddendumRefund(e.target.value)} />
                      )}
                      <div>
                        <button type="button" className="btn-primary" disabled={busy} onClick={handleCreateAddendum} style={{ padding: '8px 16px', fontSize: '13px' }}>
                          Lưu & Niêm phong Phụ lục
                        </button>
                      </div>
                    </div>
                  )}
                </div>
              )}

              <div style={{ display: 'flex', gap: '10px', flexWrap: 'wrap' }}>
                {['Rejected', 'Expired', 'Draft'].includes(contract.status) && (
                  <button type="button" className="btn-outline" style={{ padding: '7px 14px', fontSize: '13px' }} onClick={() => setShowReissueBox(!showReissueBox)}>
                    ↻ Phát hành lại phiên bản mới (v{contract.currentVersion + 1})
                  </button>
                )}
                {!['Signed', 'Cancelled'].includes(contract.status) && (
                  <button
                    type="button"
                    className="btn-outline"
                    style={{ padding: '7px 14px', fontSize: '13px', color: '#b91c1c', borderColor: '#b91c1c' }}
                    onClick={() => setShowCancelBox(!showCancelBox)}
                  >
                    ✕ Hủy hợp đồng
                  </button>
                )}
              </div>

              {showReissueBox && (
                <div style={{ marginTop: '10px', padding: '12px', background: '#fff', border: '1px solid #e4dacb', borderRadius: '6px', display: 'grid', gap: '8px' }}>
                  <input
                    className="form-control"
                    maxLength={10}
                    placeholder="Cập nhật SĐT người mua (10 chữ số, để trống nếu giữ nguyên)"
                    value={reissuePhone}
                    onChange={(e) => setReissuePhone(e.target.value.replace(/\D/g, '').slice(0, 10))}
                  />
                  <input className="form-control" placeholder="Cập nhật địa chỉ người mua" value={reissueAddress} onChange={(e) => setReissueAddress(e.target.value)} />
                  <input className="form-control" placeholder="Ghi chú phiên bản mới..." value={reissueNote} onChange={(e) => setReissueNote(e.target.value)} />
                  <div>
                    <button type="button" className="btn-primary" disabled={busy} onClick={handleAdminReissue} style={{ padding: '8px 16px', fontSize: '13px' }}>
                      Phát hành v{contract.currentVersion + 1} & Gửi lại Khách
                    </button>
                  </div>
                </div>
              )}

              {showCancelBox && (
                <div style={{ marginTop: '10px', display: 'flex', gap: '8px', flexWrap: 'wrap' }}>
                  <input className="form-control" style={{ flex: 1, minWidth: '240px' }} placeholder="Nhập lý do hủy hợp đồng *" value={cancelReason} onChange={(e) => setCancelReason(e.target.value)} />
                  <button type="button" className="btn-outline" style={{ color: '#b91c1c', borderColor: '#b91c1c', padding: '8px 14px', fontSize: '13px' }} disabled={busy} onClick={handleAdminCancel}>
                    Xác nhận hủy
                  </button>
                </div>
              )}
            </div>
          )}

          {/* AUDIT LOG PANEL */}
          {showAudit && auditData && (
            <div style={{ marginTop: '18px', border: '1px solid #e4dacb', borderRadius: '8px', padding: '14px', background: '#fff' }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '10px', flexWrap: 'wrap', gap: '8px' }}>
                <strong style={{ fontSize: '14px' }}>Nhật ký kiểm toán (Hash-Chain Append-Only)</strong>
                <span style={{ fontSize: '12px', fontWeight: 600, color: auditData.auditChainValid ? '#166534' : '#991b1b' }}>
                  {auditData.auditChainValid ? '✓ Chuỗi băm toàn vẹn' : `⚠ Đứt chuỗi tại mắt xích #${auditData.brokenAuditSequence}`}
                </span>
              </div>
              <div style={{ maxHeight: '220px', overflowY: 'auto', fontSize: '12px' }}>
                {(auditData.logs || []).map((log: any) => (
                  <div key={log.id} style={{ padding: '8px 0', borderBottom: '1px solid #f0ece4' }}>
                    <div>
                      <strong>#{log.sequence} [{log.action}]</strong> — {log.actorEmail || 'system'} ({log.actorRole}) • {formatDateTime(log.createdAt)}
                      {log.beforeStatus || log.afterStatus ? ` • ${log.beforeStatus || '—'} → ${log.afterStatus || '—'}` : ''}
                    </div>
                    <div style={{ fontSize: '11px', color: '#777', wordBreak: 'break-all' }}>
                      Hash: <code>{String(log.entryHash || '').slice(0, 32)}...</code>
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
};

export default ContractDetailModal;
