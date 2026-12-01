import React, { useState, useEffect } from 'react';
import { X, Trash2, ShoppingBag, ArrowRight, ShieldCheck, Tag, Sparkles } from 'lucide-react';
import { CartItem } from '../types';
import {
  computeCouponDiscount,
  computePriceBreakdown,
  FREE_SHIPPING_THRESHOLD,
  VALID_COUPONS
} from '../utils/coupons';

interface CartDrawerProps {
  isOpen: boolean;
  onClose: () => void;
  cart: CartItem[];
  onUpdateQuantity: (productId: string, quantity: number) => void;
  onRemoveItem: (productId: string) => void;
  onCheckout: (discountCode: string) => void;
  prefillCoupon?: string | null;
  onPrefillConsumed?: () => void;
}

export default function CartDrawer({
  isOpen,
  onClose,
  cart,
  onUpdateQuantity,
  onRemoveItem,
  onCheckout,
  prefillCoupon,
  onPrefillConsumed
}: CartDrawerProps) {
  const [couponInput, setCouponInput] = useState('');
  const [appliedCode, setAppliedCode] = useState('');
  const [couponError, setCouponError] = useState('');
  const [couponSuccess, setCouponSuccess] = useState('');

  const breakdown = computePriceBreakdown(cart, appliedCode);

  const applyCoupon = (rawCode: string) => {
    setCouponError('');
    setCouponSuccess('');

    const code = rawCode.trim().toUpperCase();
    if (!code) {
      setCouponError('Enter a promo code first.');
      return;
    }

    if (!VALID_COUPONS.includes(code as typeof VALID_COUPONS[number])) {
      setCouponError('Invalid discount code. Try WELCOME10, VALENTINE, or GLOW50!');
      return;
    }

    if (code === 'GLOW50' && !cart.some(item => item.product.id === 'hydra-glow-serum')) {
      setCouponError('GLOW50 is only valid when Hydra-Glow Serum is in your cart!');
      return;
    }

    const amount = computeCouponDiscount(code, cart, breakdown.subtotal);
    if (amount <= 0) {
      setCouponError('This code cannot be applied to your current cart.');
      return;
    }

    setAppliedCode(code);
    if (code === 'WELCOME10') setCouponSuccess('WELCOME10 (10% Off) applied successfully! 🎉');
    if (code === 'VALENTINE') setCouponSuccess('VALENTINE Special (₨ 500 Off) applied! ❤️');
    if (code === 'GLOW50') setCouponSuccess('GLOW50 (50% Off Hydra-Glow Serum) applied! ✨');
  };

  const handleSubmitCoupon = (e: React.FormEvent) => {
    e.preventDefault();
    applyCoupon(couponInput);
  };

  // Apply a coupon handed over by the routine quiz
  useEffect(() => {
    if (!isOpen || !prefillCoupon) return;
    setCouponInput(prefillCoupon);
    applyCoupon(prefillCoupon);
    onPrefillConsumed?.();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isOpen, prefillCoupon]);

  if (!isOpen) return null;

  return (
    <div className="fixed inset-0 z-50 flex justify-end bg-black/50 backdrop-blur-xs animate-fadeIn">
      <div className="absolute inset-0 cursor-pointer" onClick={onClose} />

      <div className="w-full max-w-md bg-[#FAF8F5] text-[#2D332D] h-full flex flex-col justify-between relative z-10 shadow-2xl animate-slideLeft">

        <div className="p-6 border-b border-neutral-200 bg-white flex justify-between items-center">
          <div className="flex items-center gap-2">
            <ShoppingBag className="w-5 h-5 text-[#788F76]" />
            <h3 className="font-sans text-lg font-bold tracking-tight">Your Organic Cart</h3>
            <span className="text-xs bg-[#788F76]/10 text-[#788F76] font-semibold px-2 py-0.5 rounded-full">
              {cart.reduce((sum, item) => sum + item.quantity, 0)} items
            </span>
          </div>
          <button
            id="close-cart-btn"
            onClick={onClose}
            className="p-1.5 hover:bg-neutral-100 rounded-full text-neutral-500 hover:text-black transition-colors"
            title="Close Drawer"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        <div className="flex-1 overflow-y-auto p-6 space-y-6">
          {cart.length === 0 ? (
            <div className="flex flex-col items-center justify-center h-64 text-center space-y-4">
              <div className="w-16 h-16 bg-[#788F76]/10 rounded-full flex items-center justify-center text-[#788F76]">
                <ShoppingBag className="w-8 h-8" />
              </div>
              <div>
                <h4 className="font-semibold text-neutral-800">Your cart is feeling empty</h4>
                <p className="text-xs text-neutral-500 mt-1 max-w-[240px]">
                  Add some natural glow with our organic, dermatologist-tested skincare formulations made with love.
                </p>
              </div>
              <button
                id="cart-shop-now-btn"
                onClick={onClose}
                className="bg-[#788F76] text-white hover:bg-[#5E725C] text-xs font-semibold px-6 py-2.5 rounded-lg transition-colors cursor-pointer"
              >
                Explore Products
              </button>
            </div>
          ) : (
            <div className="space-y-4">
              {cart.map((item) => (
                <div
                  key={item.product.id}
                  className="flex gap-4 p-3 bg-white rounded-xl border border-neutral-100 shadow-xs relative"
                >
                  <div className="w-20 h-20 bg-neutral-50 rounded-lg overflow-hidden shrink-0 border border-neutral-100">
                    <img
                      src={item.product.image}
                      alt={item.product.name}
                      className="w-full h-full object-cover"
                      referrerPolicy="no-referrer"
                    />
                  </div>

                  <div className="flex-1 flex flex-col justify-between">
                    <div>
                      <h4 className="text-xs font-bold text-neutral-800 pr-6">{item.product.name}</h4>
                      <p className="text-[10px] text-neutral-400 font-mono mt-0.5">{item.product.skinType}</p>
                    </div>

                    <div className="flex justify-between items-center mt-2">
                      <div className="flex items-center border border-neutral-200 rounded-md overflow-hidden bg-[#FAF8F5]">
                        <button
                          onClick={() => onUpdateQuantity(item.product.id, item.quantity - 1)}
                          className="px-2 py-1 text-xs text-neutral-500 hover:bg-neutral-100 font-bold cursor-pointer"
                          title="Decrease"
                        >
                          -
                        </button>
                        <span className="px-2 py-1 text-xs font-semibold text-neutral-700 min-w-6 text-center">
                          {item.quantity}
                        </span>
                        <button
                          onClick={() => onUpdateQuantity(item.product.id, item.quantity + 1)}
                          className="px-2 py-1 text-xs text-neutral-500 hover:bg-neutral-100 font-bold cursor-pointer disabled:opacity-40"
                          title="Increase"
                          disabled={item.quantity >= item.product.stock}
                        >
                          +
                        </button>
                      </div>

                      <span className="text-sm font-bold text-[#788F76]">
                        ₨ {(item.product.price * item.quantity).toLocaleString()}
                      </span>
                    </div>
                  </div>

                  <button
                    onClick={() => onRemoveItem(item.product.id)}
                    className="absolute top-3 right-3 text-neutral-300 hover:text-red-500 p-1 transition-colors"
                    title="Remove item"
                  >
                    <Trash2 className="w-4 h-4" />
                  </button>
                </div>
              ))}
            </div>
          )}

          {cart.length > 0 && breakdown.subtotal < FREE_SHIPPING_THRESHOLD && (
            <div className="bg-[#FAF8F5] border border-neutral-200 rounded-xl p-3 flex gap-2.5 items-start">
              <Sparkles className="w-4.5 h-4.5 text-[#D1A066] shrink-0 mt-0.5 animate-pulse" />
              <div className="text-[11px] text-neutral-600">
                Add just <strong className="text-neutral-800">₨ {(FREE_SHIPPING_THRESHOLD - breakdown.subtotal).toLocaleString()}</strong> more to get <strong className="text-neutral-800">FREE delivery</strong> nationwide! 🇵🇰
              </div>
            </div>
          )}
        </div>

        {cart.length > 0 && (
          <div className="p-6 border-t border-neutral-200 bg-white space-y-4">

            <form onSubmit={handleSubmitCoupon} className="flex gap-2">
              <div className="relative flex-1">
                <Tag className="w-4 h-4 text-neutral-400 absolute left-3 top-1/2 -translate-y-1/2" />
                <input
                  id="cart-coupon-input"
                  type="text"
                  placeholder="Promo Code (GLOW50, VALENTINE)"
                  value={couponInput}
                  onChange={(e) => setCouponInput(e.target.value)}
                  className="w-full bg-[#FAF8F5] border border-neutral-200 text-xs px-9 py-2.5 rounded-lg focus:outline-none focus:ring-1 focus:ring-[#788F76] focus:border-[#788F76] text-neutral-800"
                />
              </div>
              <button
                id="apply-coupon-btn"
                type="submit"
                className="bg-[#2D332D] text-[#FAF8F5] hover:bg-neutral-800 text-xs font-semibold px-4 py-2.5 rounded-lg transition-colors cursor-pointer"
              >
                Apply
              </button>
            </form>

            {couponError && <p className="text-[10px] text-red-500 font-medium">{couponError}</p>}
            {couponSuccess && <p className="text-[10px] text-[#788F76] font-medium">{couponSuccess}</p>}

            <div className="space-y-2 pt-1 border-t border-neutral-100">
              <div className="flex justify-between text-xs text-neutral-500">
                <span>Subtotal:</span>
                <span className="font-semibold text-neutral-800">₨ {breakdown.subtotal.toLocaleString()}</span>
              </div>
              <div className="flex justify-between text-xs text-neutral-500">
                <span>Shipping nationwide:</span>
                <span className="font-semibold text-neutral-800">
                  {breakdown.shipping === 0 ? 'FREE' : `₨ ${breakdown.shipping.toLocaleString()}`}
                </span>
              </div>
              {breakdown.discount > 0 && (
                <div className="flex justify-between text-xs text-[#788F76] font-semibold">
                  <span>Discount ({breakdown.discountCode}):</span>
                  <span>- ₨ {breakdown.discount.toLocaleString()}</span>
                </div>
              )}
              <div className="flex justify-between text-sm font-bold border-t border-neutral-100 pt-2 text-[#2D332D]">
                <span>Total Amount:</span>
                <span className="text-base text-[#788F76]">₨ {breakdown.total.toLocaleString()}</span>
              </div>
            </div>

            <button
              id="cart-checkout-btn"
              onClick={() => onCheckout(breakdown.discountCode)}
              className="w-full bg-[#788F76] text-[#FAF8F5] hover:bg-[#5E725C] font-semibold py-3 px-4 rounded-lg flex items-center justify-center gap-2 transition-all duration-300 shadow-md hover:scale-[1.01] cursor-pointer"
            >
              <span>Proceed to Checkout (COD)</span>
              <ArrowRight className="w-4 h-4" />
            </button>

            <div className="flex items-center justify-center gap-1 text-[10px] text-neutral-400 font-mono">
              <ShieldCheck className="w-3.5 h-3.5 text-[#D1A066]" />
              <span>Dermatologist Approved Skincare • Cash on Delivery</span>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
