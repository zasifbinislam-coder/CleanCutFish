/**
 * Server-side order pricing. The browser only sends *what* the customer wants
 * (productId + weightLabel + qty + coupon code); every price, discount,
 * delivery fee and total is recomputed here from the catalog so a tampered
 * request cannot buy fish at a custom price.
 */
import products from "@/data/products.json";
import { applyCoupon } from "@/lib/coupons";

export const FREE_DELIVERY_FROM = 1500;
export const DELIVERY_FEE = 80;
export const MAX_QTY_PER_LINE = 50;
export const MAX_LINES = 30;

export function priceOrder(inputLines, couponCode) {
  if (!Array.isArray(inputLines) || inputLines.length === 0 || inputLines.length > MAX_LINES) {
    return { ok: false, error: "Your basket is empty or too large." };
  }
  const lines = [];
  for (const l of inputLines) {
    const p = products.find((x) => x.id === l?.productId);
    if (!p) return { ok: false, error: "A product in your basket is no longer available." };
    const w = (p.weights || []).find((x) => x.label === l.weightLabel);
    if (!w) return { ok: false, error: `Invalid pack size for ${p.name}.` };
    const qty = Number(l.qty);
    if (!Number.isInteger(qty) || qty < 1 || qty > MAX_QTY_PER_LINE) {
      return { ok: false, error: `Invalid quantity for ${p.name}.` };
    }
    lines.push({
      productId: p.id,
      name: String(l.name || p.name).slice(0, 120),
      image: p.image,
      region: p.region,
      weightLabel: w.label,
      kg: w.kg,
      unitPrice: p.pricePerKg * w.multiplier,
      qty,
    });
  }
  const subtotal = lines.reduce((s, l) => s + l.unitPrice * l.qty, 0);

  let discount = 0;
  let appliedCode = null;
  if (couponCode) {
    const res = applyCoupon(String(couponCode).slice(0, 40), subtotal);
    if (!res.ok) return { ok: false, error: res.error };
    discount = res.discount;
    appliedCode = res.coupon.code;
  }
  const delivery = subtotal >= FREE_DELIVERY_FROM ? 0 : DELIVERY_FEE;
  const total = Math.max(0, subtotal - discount + delivery);
  return { ok: true, lines, subtotal, discount, couponCode: appliedCode, delivery, total };
}
