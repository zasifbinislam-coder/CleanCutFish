/**
 * POST /api/orders — the only way to create an order.
 * Prices/discounts/delivery/total are recomputed on the server; stock is
 * reserved atomically (when the product row exists in the DB); the order is
 * written with the service-role key (direct anon INSERT on `orders` is
 * revoked by migration 0006). Emails are sent from here, not from a
 * client-callable "send this HTML" endpoint.
 */
import { randomBytes } from "node:crypto";
import { getSupabaseAdmin } from "@/lib/supabase/server";
import { priceOrder } from "@/lib/pricing";
import { limited, ipOf } from "@/lib/orderRate";
import { sendEmail, orderReceivedCustomerEmail, orderReceivedAdminEmail } from "@/lib/email";

export const runtime = "nodejs";

const ADMIN_EMAIL = process.env.ORDER_ADMIN_EMAIL || "zasifbinislam@gmail.com";
const METHODS = ["cod", "bkash", "nagad"];
const str = (v, n) => String(v ?? "").trim().slice(0, n);

export async function POST(req) {
  if (limited(`order:${ipOf(req)}`, 8, 10 * 60 * 1000)) {
    return Response.json({ error: "Too many orders. Please try again later." }, { status: 429 });
  }
  let body;
  try { body = await req.json(); } catch {
    return Response.json({ error: "Invalid JSON" }, { status: 400 });
  }

  const name = str(body.name, 120);
  const phone = str(body.phone, 30);
  const address = str(body.address, 500);
  const method = str(body.method, 10);
  if (!name || !phone || !address) {
    return Response.json({ error: "Name, phone and address are required." }, { status: 400 });
  }
  if (!/^\+?[\d\s\-()]{7,20}$/.test(phone)) {
    return Response.json({ error: "Invalid phone number." }, { status: 400 });
  }
  if (!METHODS.includes(method)) {
    return Response.json({ error: "Invalid payment method." }, { status: 400 });
  }
  const txnId = str(body.txnId, 60);
  if (method !== "cod" && !txnId) {
    return Response.json({ error: "Transaction ID is required for bKash/Nagad." }, { status: 400 });
  }

  const priced = priceOrder(body.lines, body.couponCode);
  if (!priced.ok) return Response.json({ error: priced.error }, { status: 400 });

  const admin = getSupabaseAdmin();
  if (!admin) {
    return Response.json({ error: "Ordering is temporarily unavailable." }, { status: 503 });
  }

  // Attach the order to the logged-in customer only if their token verifies.
  let userId = null;
  let userEmail = null;
  const token = (req.headers.get("authorization") || "").replace(/^Bearer\s+/i, "");
  if (token) {
    const { data } = await admin.auth.getUser(token);
    if (data?.user) { userId = data.user.id; userEmail = data.user.email; }
  }

  // Reserve stock atomically per product that exists in the DB.
  const reserved = [];
  const need = new Map();
  for (const l of priced.lines) need.set(l.productId, (need.get(l.productId) || 0) + l.qty);
  const release = async () => {
    for (const [pid, q] of reserved) await admin.rpc("release_stock", { p_id: pid, p_qty: q });
  };
  for (const [pid, qty] of need) {
    const { data, error } = await admin.rpc("reserve_stock", { p_id: pid, p_qty: qty });
    if (error) {
      console.error("[/api/orders] reserve_stock", error);
      await release();
      return Response.json({ error: "Could not place the order. Please try again." }, { status: 503 });
    }
    if (data === false) {
      await release();
      return Response.json({ error: "Sorry, one of the items just went out of stock." }, { status: 409 });
    }
    reserved.push([pid, qty]);
  }

  const id = "CCF-" + randomBytes(4).toString("hex").toUpperCase();
  const row = {
    id,
    user_id: userId,
    user_email: userEmail || str(body.email, 160) || "guest",
    name, phone,
    email: str(body.email, 160) || userEmail || null,
    address,
    city: str(body.city, 80) || null,
    zone: str(body.zone, 80) || null,
    notes: str(body.notes, 1000) || null,
    method,
    txn_id: txnId || null,
    coupon_code: priced.couponCode,
    subtotal: priced.subtotal,
    discount: priced.discount,
    delivery: priced.delivery,
    total: priced.total,
    status: "received",
    lines: priced.lines,
  };
  const { error } = await admin.from("orders").insert(row);
  if (error) {
    console.error("[/api/orders] insert", error);
    await release();
    return Response.json({ error: "Could not place the order. Please try again." }, { status: 503 });
  }

  const order = { ...row, txnId: row.txn_id };
  const jobs = [sendEmail({ to: ADMIN_EMAIL, subject: `🆕 New order ${id} · ৳${priced.total.toLocaleString("en-IN")} · ${method}`, html: orderReceivedAdminEmail(order) })];
  if (row.email) jobs.push(sendEmail({ to: row.email, subject: `Order received · ${id}`, html: orderReceivedCustomerEmail(order) }));
  await Promise.allSettled(jobs); // best-effort; the order is already stored

  return Response.json({
    ok: true,
    order: { id, name, method, total: priced.total, subtotal: priced.subtotal, discount: priced.discount, delivery: priced.delivery, status: "received", lines: priced.lines, createdAt: new Date().toISOString() },
  }, { status: 201 });
}
