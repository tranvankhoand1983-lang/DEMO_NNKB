import React, { useState, useEffect } from 'react';
import api from '../../services/api';
import { useLocation } from 'react-router-dom';
import { useNotification } from '../../store/NotificationContext';
import './AdminLayout.css';


interface Order {
  id: string;
  firstName: string;
  lastName: string;
  totalAmount: number;
  orderStatus: string;
  paymentStatus?: string;
  paymentMethod?: string;
  createdAt: string;
  items: any[];
}

const normalizeStatusLabel = (status: string) => {
  const s = (status || '').trim();
  if (s === 'Pending') return 'Chờ xác nhận';
  if (s === 'Confirmed' || s === 'Processing') return 'Chờ lấy hàng';
  if (s === 'Shipping') return 'Chờ giao hàng';
  if (s === 'Completed') return 'Hoàn tất';
  if (s === 'Cancelled') return 'Hủy';
  return s;
};

const getAllowedNextStatuses = (order: Order): string[] => {
  const cur = normalizeStatusLabel(order.orderStatus);
  const isCod = (order.paymentMethod || '').toLowerCase() === 'cod';
  const isPaid = (order.paymentStatus || '').toLowerCase() === 'paid';

  if (cur === 'Hoàn tất' || cur === 'Hủy') return [];
  if (!isCod && !isPaid) return ['Hủy'];

  const transitions: Record<string, string[]> = {
    'Chờ thanh toán': ['Hủy'],
    'Chờ xác nhận': ['Chờ lấy hàng', 'Hủy'],
    'Chờ lấy hàng': ['Chờ giao hàng', 'Hủy'],
    'Chờ giao hàng': ['Hoàn tất', 'Hủy']
  };
  return transitions[cur] || [];
};

const OrderList: React.FC = () => {
  const location = useLocation();
  const searchParams = new URLSearchParams(location.search);
  const searchKeyword = searchParams.get('search') || '';

  const [orders, setOrders] = useState<Order[]>([]);
  const { showNotification } = useNotification();
  const [isLoading, setIsLoading] = useState(true);


  const fetchOrders = async () => {
    try {
      setIsLoading(true);
      const res = await api.get(`/orders?search=${encodeURIComponent(searchKeyword)}`);
      setOrders(res.data);
    } catch (err) {
      console.error(err);
    } finally {
      setIsLoading(false);
    }
  };

  useEffect(() => {
    fetchOrders();
  }, [searchKeyword]);

  const updateStatus = async (id: string, newStatus: string) => {
    try {
      await api.patch(`/orders/${id}/status`, { status: newStatus });
      fetchOrders();
      showNotification('Cập nhật trạng thái thành công', 'success');
    } catch (err: any) {
      showNotification(err?.response?.data?.message || 'Không thể cập nhật trạng thái.', 'error');
    }
  };

  const getStatusColor = (status: string) => {
    const s = normalizeStatusLabel(status);
    switch (s) {
      case 'Chờ thanh toán': return '#d97706';
      case 'Chờ xác nhận': return '#f59e0b';
      case 'Chờ lấy hàng': return '#3b82f6';
      case 'Chờ giao hàng': return '#8b5cf6';
      case 'Hoàn tất': return '#10b981';
      case 'Hủy': return '#ef4444';
      default: return '#6b7280';
    }
  };

  return (
    <div className="admin-page">
      <div className="admin-header">
        <h2 className="admin-title">Quản lý Đơn hàng</h2>
      </div>

      <div className="admin-card">
        <table className="admin-table">
          <thead>
            <tr>
              <th>ID</th>
              <th>Khách hàng</th>
              <th>Tổng tiền</th>
              <th>Ngày đặt</th>
              <th>Trạng thái</th>
              <th>Thao tác</th>
            </tr>
          </thead>
          <tbody>
            {isLoading ? (
              <tr><td colSpan={6} style={{ textAlign: 'center' }}>Đang tải...</td></tr>
            ) : (orders && Array.isArray(orders) && orders.length > 0) ? orders.map(o => {
              const currentLabel = normalizeStatusLabel(o.orderStatus);
              const nextOptions = getAllowedNextStatuses(o);
              const isTerminal = nextOptions.length === 0;
              return (
              <tr key={o.id}>
                <td>#{o.id}</td>
                <td style={{ fontWeight: 600 }}>{o.firstName} {o.lastName}</td>
                <td>{new Intl.NumberFormat('vi-VN').format(o.totalAmount)}₫</td>
                <td>{new Date(o.createdAt).toLocaleDateString('vi-VN')}</td>
                <td>
                  <span className="badge" style={{ backgroundColor: getStatusColor(currentLabel), color: 'white' }}>
                    {currentLabel}
                  </span>
                </td>
                <td>
                  {isTerminal ? (
                    <span style={{ fontSize: 12, color: '#888', fontStyle: 'italic' }}>Đã kết thúc</span>
                  ) : (
                    <select
                      className="status-select"
                      value={currentLabel}
                      onChange={(e) => {
                        const val = e.target.value;
                        if (val !== currentLabel) updateStatus(o.id, val);
                      }}
                      style={{ padding: '4px 8px', borderRadius: '4px', border: '1px solid #ddd' }}
                    >
                      <option value={currentLabel}>{currentLabel}</option>
                      {nextOptions.map((st) => (
                        <option key={st} value={st}>{st}</option>
                      ))}
                    </select>
                  )}
                </td>
              </tr>
              );
            }) : (
              <tr><td colSpan={6} style={{ textAlign: 'center' }}>Không có đơn hàng nào</td></tr>
            )}
          </tbody>
        </table>
      </div>
    </div>
  );
};

export default OrderList;
