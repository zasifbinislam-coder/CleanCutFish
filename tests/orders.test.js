import { test, expect, vi, beforeEach } from "vitest";

const calls = { inserts: [], rpc: [] };
let stockOk = true;
let insertErr = null;
const admin = {
  rpc: async (fn, args) => { calls.rpc.push([fn, args]); return fn === "reserve_stock" ? { data: stockOk, error: null } : { data: null, error: null }; },
  from: (t) => ({ insert: async (row) => { calls.inserts.push([t, row]); return { error: insertErr }; } }),
  auth: { getUser: async () => ({ data: { user: null } }) },
};
vi.mock("@/lib/supabase/server", () => ({ getSupabaseAdmin: () => admin }));
vi.mock("@/lib/email", () => ({ sendEmail: async () => true, orderReceivedAdminEmail: () => "", orderReceivedCustomerEmail: () => "", orderStatusEmail: () => "" }));

const { POST } = await import("../app/api/orders/route.js");
const { resetLimits } = await import("../lib/orderRate.js");
const { priceOrder } = await import("../lib/pricing.js");
const products = (await import("../data/products.json")).default;

const p = products[0];
const w = p.weights[0];
const mk = (over = {}, ip = "1.1.1.1") => new Request("http://x/api/orders", {
  method: "POST",
  headers: { "content-type": "application/json", "x-forwarded-for": ip },
  body: JSON.stringify({ name: "A", phone: "01712345678", address: "Dhaka", method: "cod",
    lines: [{ productId: p.id, weightLabel: w.label, qty: 2, unitPrice: 1, name: "x" }], ...over }),
});

beforeEach(() => { calls.inserts = []; calls.rpc = []; stockOk = true; insertErr = null; resetLimits(); });

test("server ignores client prices and totals", async () => {
  const res = await POST(mk({ total: 1, subtotal: 1, lines: [{ productId: p.id, weightLabel: w.label, qty: 2, unitPrice: 1 }] }));
  expect(res.status).toBe(201);
  const row = calls.inserts[0][1];
  expect(row.subtotal).toBe(p.pricePerKg * w.multiplier * 2);
  expect(row.total).toBe(row.subtotal - row.discount + row.delivery);
  expect(row.total).toBeGreaterThan(100);
});

test("unknown product / bad qty / bad coupon / bad method rejected", async () => {
  expect((await POST(mk({ lines: [{ productId: "nope", weightLabel: "1 kg", qty: 1 }] }))).status).toBe(400);
  expect((await POST(mk({ lines: [{ productId: p.id, weightLabel: w.label, qty: -3 }] }))).status).toBe(400);
  expect((await POST(mk({ couponCode: "FREEFISH" }))).status).toBe(400);
  expect((await POST(mk({ method: "bkash" }))).status).toBe(400); // needs txnId
  expect(calls.inserts.length).toBe(0);
});

test("out of stock -> 409, nothing inserted", async () => {
  stockOk = false;
  expect((await POST(mk())).status).toBe(409);
  expect(calls.inserts.length).toBe(0);
});

test("insert failure -> 503 and stock released", async () => {
  insertErr = { message: "db down" };
  expect((await POST(mk())).status).toBe(503);
  expect(calls.rpc.some(([f]) => f === "release_stock")).toBe(true);
});

test("coupon applied once from server catalog; delivery rule", () => {
  const r = priceOrder([{ productId: p.id, weightLabel: w.label, qty: 1 }], "FRESH10");
  expect(r.ok).toBe(true);
  expect(r.discount).toBe(Math.round(r.subtotal * 0.1));
  const big = priceOrder([{ productId: p.id, weightLabel: w.label, qty: 5 }], null);
  expect(big.delivery).toBe(big.subtotal >= 1500 ? 0 : 80);
});

test("rate limit", async () => {
  const codes = [];
  for (let i = 0; i < 10; i++) codes.push((await POST(mk({}, "8.8.8.8"))).status);
  expect(codes).toContain(429);
});
