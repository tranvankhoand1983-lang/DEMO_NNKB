import React, { createContext, useContext, useState, useCallback } from 'react';

interface VoucherContextType {
  isVoucherOpen: boolean;
  voucherTab: 'available' | 'mine';
  highlightPromotionId: number | null;
  openVoucher: (tab?: 'available' | 'mine', highlightId?: number | null) => void;
  closeVoucher: () => void;
}

const VoucherContext = createContext<VoucherContextType | undefined>(undefined);

export const VoucherProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [isVoucherOpen, setIsVoucherOpen] = useState(false);
  const [voucherTab, setVoucherTab] = useState<'available' | 'mine'>('available');
  const [highlightPromotionId, setHighlightPromotionId] = useState<number | null>(null);

  const openVoucher = useCallback((tab: 'available' | 'mine' = 'available', highlightId: number | null = null) => {
    setVoucherTab(tab);
    setHighlightPromotionId(highlightId);
    setIsVoucherOpen(true);
  }, []);

  const closeVoucher = useCallback(() => {
    setIsVoucherOpen(false);
    setHighlightPromotionId(null);
  }, []);

  return (
    <VoucherContext.Provider value={{ isVoucherOpen, voucherTab, highlightPromotionId, openVoucher, closeVoucher }}>
      {children}
    </VoucherContext.Provider>
  );
};

export const useVouchers = () => {
  const context = useContext(VoucherContext);
  if (!context) throw new Error('useVouchers must be used within a VoucherProvider');
  return context;
};
