import React, { useState, useEffect, useRef } from 'react';
import { Link, useLocation, Navigate, Outlet, useNavigate } from 'react-router-dom';
import { useAuth } from '../../store/AuthContext';
import { useMessaging } from '../../store/MessagingContext';
import { 
  LayoutDashboard, 
  Gem, 
  FolderTree, 
  Layers,
  Gift, 
  Users, 
  FileText, 
  FileCheck2,
  ShoppingBag, 
  MessageSquare,
  Settings,
  LogOut,
  Home,
  Bell,
  Moon,
  Sun,
  Search,
  TrendingUp
} from 'lucide-react';
import './AdminLayout.css';

const AdminLayout: React.FC = () => {
  const { user, isAuthenticated, logout } = useAuth();
  const {
    storeUnreadMessages,
    storeUnreadNotifications,
    storeNotifications,
    markNotificationRead,
    markAllNotificationsRead
  } = useMessaging();
  const location = useLocation();
  const navigate = useNavigate();
  const [searchQuery, setSearchQuery] = useState('');
  const [notifOpen, setNotifOpen] = useState(false);
  const [darkMode, setDarkMode] = useState<boolean>(() => sessionStorage.getItem('velmora_admin_dark') === '1');
  const notifRef = useRef<HTMLDivElement>(null);

  const toggleDarkMode = () => {
    setDarkMode((prev) => {
      const next = !prev;
      sessionStorage.setItem('velmora_admin_dark', next ? '1' : '0');
      return next;
    });
  };

  useEffect(() => {
    const onOutside = (e: MouseEvent) => {
      if (notifRef.current && !notifRef.current.contains(e.target as Node)) {
        setNotifOpen(false);
      }
    };
    document.addEventListener('mousedown', onOutside);
    return () => document.removeEventListener('mousedown', onOutside);
  }, []);

  // Sync search input with URL params on navigation (must stay before early return to satisfy Rules of Hooks)
  useEffect(() => {
    const params = new URLSearchParams(location.search);
    setSearchQuery(params.get('search') || '');
  }, [location.search]);

  // Protect the route
  if (!isAuthenticated || user?.role !== 'admin') {
    return <Navigate to="/" replace />;
  }

  const handleSearch = (e: React.FormEvent) => {
    e.preventDefault();
    if (!searchQuery.trim()) {
      // Clear search if empty
      const params = new URLSearchParams(location.search);
      params.delete('search');
      navigate({ pathname: location.pathname, search: params.toString() });
      return;
    }

    // Redirect or update current page with search param
    const params = new URLSearchParams(location.search);
    params.set('search', searchQuery.trim());
    navigate({ pathname: location.pathname, search: params.toString() });
  };

  const navItems = [
    { path: '/admin', label: 'Tổng quan', icon: <LayoutDashboard size={20} /> },
    { path: '/admin/products', label: 'Sản phẩm', icon: <Gem size={20} /> },
    { path: '/admin/categories', label: 'Danh mục', icon: <FolderTree size={20} /> },
    { path: '/admin/materials', label: 'Chất liệu', icon: <Layers size={20} /> },
    { path: '/admin/promotions', label: 'Khuyến mãi', icon: <Gift size={20} /> },
    { path: '/admin/customers', label: 'Khách hàng', icon: <Users size={20} /> },
    { path: '/admin/content', label: 'Nội dung', icon: <FileText size={20} /> },
    { path: '/admin/orders', label: 'Đơn hàng', icon: <ShoppingBag size={20} /> },
    { path: '/admin/contracts', label: 'Hợp đồng điện tử', icon: <FileCheck2 size={20} /> },
    { path: '/admin/messages', label: 'Tin nhắn', icon: <MessageSquare size={20} />, badge: storeUnreadMessages },
    { path: '/admin/ai-prediction', label: 'AI Dự báo', icon: <TrendingUp size={20} /> },
    { path: '/admin/settings', label: 'Bảo mật & Giám sát', icon: <Settings size={20} /> },
  ];

  return (
    <div className={`admin-layout${darkMode ? ' admin-layout--dark' : ''}`}>
      {/* Sidebar */}
      <aside className="admin-sidebar">
        <div className="admin-sidebar__logo">
          <Link to="/">
            <span className="admin-sidebar__logo-text">VELMORA</span>
            <span className="admin-sidebar__logo-sub">ADMIN PORTAL</span>
          </Link>
        </div>

        <nav className="admin-sidebar__nav">
          {navItems.map((item) => (
            <Link
              key={item.path}
              to={item.path}
              className={`admin-sidebar__link ${location.pathname === item.path ? 'active' : ''}`}
            >
              <span className="admin-sidebar__link-icon">{item.icon}</span>
              <span className="admin-sidebar__link-label" style={{ flex: 1 }}>{item.label}</span>
              {(item as any).badge > 0 && (
                <span style={{
                  background: '#c0392b',
                  color: '#fff',
                  fontSize: 11,
                  fontWeight: 600,
                  borderRadius: 10,
                  padding: '1px 7px',
                  minWidth: 20,
                  textAlign: 'center'
                }}>
                  {(item as any).badge > 99 ? '99+' : (item as any).badge}
                </span>
              )}
            </Link>
          ))}
        </nav>

        <div className="admin-sidebar__footer">
          <div className="admin-sidebar__user">
            <div className="admin-sidebar__user-avatar">
              {user.name.charAt(0).toUpperCase()}
            </div>
            <div className="admin-sidebar__user-info">
              <span className="admin-sidebar__user-name">{user.name}</span>
              <span className="admin-sidebar__user-role">Administrator</span>
            </div>
          </div>
          <button className="admin-sidebar__logout" onClick={logout}>
            <LogOut size={16} /> Đăng xuất
          </button>
        </div>
      </aside>

      {/* Main Content */}
      <main className="admin-main">
        <header className="admin-header">
          <form className="admin-header__search" onSubmit={handleSearch}>
            <Search size={18} className="search-icon" />
            <input 
              type="text" 
              placeholder="Tìm kiếm nhanh..." 
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
            />
          </form>
          <div className="admin-header__actions">
            <Link to="/" className="admin-header__store-btn">
              <Home size={16} /> Quay lại cửa hàng
            </Link>
            <div style={{ position: 'relative' }} ref={notifRef}>
              <button
                className="admin-header__btn"
                onClick={() => setNotifOpen(!notifOpen)}
                aria-label="Thông báo cửa hàng"
                style={{ position: 'relative' }}
              >
                <Bell size={20} />
                {storeUnreadNotifications > 0 && (
                  <span style={{
                    position: 'absolute',
                    top: -2,
                    right: -2,
                    background: '#c0392b',
                    color: '#fff',
                    fontSize: 10,
                    fontWeight: 700,
                    minWidth: 17,
                    height: 17,
                    borderRadius: 9,
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    padding: '0 4px'
                  }}>
                    {storeUnreadNotifications > 99 ? '99+' : storeUnreadNotifications}
                  </span>
                )}
              </button>

              {notifOpen && (
                <div style={{
                  position: 'absolute',
                  top: 'calc(100% + 10px)',
                  right: 0,
                  width: 340,
                  background: '#fff',
                  border: '1px solid #e5e0d8',
                  borderRadius: 8,
                  boxShadow: '0 8px 28px rgba(0,0,0,0.12)',
                  zIndex: 1200,
                  overflow: 'hidden'
                }}>
                  <div style={{
                    display: 'flex',
                    justifyContent: 'space-between',
                    alignItems: 'center',
                    padding: '12px 14px',
                    background: '#faf8f5',
                    borderBottom: '1px solid #eee',
                    fontSize: 13
                  }}>
                    <strong>Thông báo cửa hàng ({storeUnreadNotifications})</strong>
                    {storeUnreadNotifications > 0 && (
                      <button
                        type="button"
                        onClick={() => markAllNotificationsRead('store')}
                        style={{ background: 'none', border: 'none', color: '#a88749', cursor: 'pointer', fontSize: 12, textDecoration: 'underline' }}
                      >
                        Đọc tất cả
                      </button>
                    )}
                  </div>
                  <div style={{ maxHeight: 340, overflowY: 'auto' }}>
                    {storeNotifications.length === 0 ? (
                      <div style={{ padding: 24, textAlign: 'center', color: '#888', fontSize: 13 }}>
                        Chưa có thông báo mới từ khách hàng.
                      </div>
                    ) : (
                      storeNotifications.map((n) => (
                        <button
                          key={n.id}
                          type="button"
                          onClick={async () => {
                            if (!n.isRead) await markNotificationRead(n.id);
                            setNotifOpen(false);
                            navigate(n.link || '/admin/messages');
                          }}
                          style={{
                            display: 'block',
                            width: '100%',
                            textAlign: 'left',
                            padding: '12px 14px',
                            border: 'none',
                            borderBottom: '1px solid #f0ece6',
                            background: n.isRead ? '#fff' : '#fdf9f0',
                            borderLeft: n.isRead ? 'none' : '3px solid #c9a96e',
                            cursor: 'pointer'
                          }}
                        >
                          <div style={{ fontSize: 13, fontWeight: 600, color: '#1c1b19', marginBottom: 3 }}>{n.title}</div>
                          <div style={{ fontSize: 12, color: '#555', lineHeight: 1.4 }}>{n.message}</div>
                          <div style={{ fontSize: 11, color: '#999', marginTop: 4 }}>
                            {new Date(n.createdAt).toLocaleString('vi-VN')}
                          </div>
                        </button>
                      ))
                    )}
                  </div>
                </div>
              )}
            </div>
            <button
              type="button"
              className="admin-header__btn"
              onClick={toggleDarkMode}
              title={darkMode ? 'Chuyển sang giao diện sáng' : 'Chuyển sang giao diện tối'}
              aria-label={darkMode ? 'Chuyển sang giao diện sáng' : 'Chuyển sang giao diện tối'}
            >
              {darkMode ? <Sun size={20} /> : <Moon size={20} />}
            </button>
          </div>
        </header>

        <div className="admin-content">
          <Outlet />
        </div>
      </main>
    </div>
  );
};

export default AdminLayout;
