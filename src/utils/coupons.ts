import { CartItem } from '../types';

export const FREE_SHIPPING_THRESHOLD = 3000;
export const STANDARD_SHIPPING_FEE = 200;
export const VALID_COUPONS = ['WELCOME10', 'VALENTINE', 'GLOW50'] as const;

export interface PriceBreakdown {
  subtotal: number;
  shipping: number;
  discountCode: string;
  discount: number;
  total: number;
}

export function computeCouponDiscount(code: string, cart: CartItem[], subtotal: number): number {
  switch (code.trim().toUpperCase()) {
    case 'WELCOME10':
      return Math.round(subtotal * 0.1);
    case 'VALENTINE':
      return Math.min(500, subtotal);
    case 'GLOW50': {
      // Half off a single Hydra-Glow Serum per order (prevents stacking the promo on bulk buys).
      const serum = cart.find((item) => item.product.id === 'hydra-glow-serum');
      return serum ? Math.round(serum.product.price * 0.5) : 0;
    }
    default:
      return 0;
  }
}

export function computePriceBreakdown(cart: CartItem[], couponCode = ''): PriceBreakdown {
  const subtotal = cart.reduce((sum, item) => sum + item.product.price * item.quantity, 0);
  const shipping = subtotal === 0 || subtotal >= FREE_SHIPPING_THRESHOLD ? 0 : STANDARD_SHIPPING_FEE;
  const code = couponCode.trim().toUpperCase();
  const discount = computeCouponDiscount(code, cart, subtotal);

  return {
    subtotal,
    shipping,
    discountCode: discount > 0 ? code : '',
    discount,
    total: Math.max(0, subtotal + shipping - discount)
  };
}
