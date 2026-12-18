/**
 * Status-change email. Admin only: the caller must present a valid Supabase
 * access token belonging to an admin profile, and the recipient/name come from
 * the stored order — not from the request body — so this can't be used to
 * send arbitrary mail to arbitrary addresses.
 */
import { getSupabaseAdmin } from "@/lib/supabase/server";
import { sendEmail, orderStatusEmail } from "@/lib/email";

export const runtime = "nodejs";

const VALID_STATUSES = ["received", "confirmed", "shipped", "delivered", "cancelled"];

export async function POST(req) {
  let body;
  try { body = await req.json(); } catch {
    return Response.json({ error: "Invalid JSON" }, { status: 400 });
  }
  const { orderId, status } = body || {};
  if (!VALID_STATUSES.includes(status)) {
    return Response.json({ error: "invalid_status" }, { status: 400 });
  }
  const admin = getSupabaseAdmin();
  if (!admin) return Response.json({ error: "unavailable" }, { status: 503 });

  const token = (req.headers.get("authorization") || "").replace(/^Bearer\s+/i, "");
  const { data: u } = token ? await admin.auth.getUser(token) : { data: null };
  if (!u?.user) return Response.json({ error: "unauthorized" }, { status: 401 });
  const { data: profile } = await admin.from("profiles").select("role").eq("id", u.user.id).maybeSingle();
  if (profile?.role !== "admin") return Response.json({ error: "forbidden" }, { status: 403 });

  const { data: order } = await admin.from("orders").select("id,name,email").eq("id", String(orderId || "")).maybeSingle();
  if (!order) return Response.json({ error: "not_found" }, { status: 404 });
  if (!order.email) return Response.json({ ok: true, skipped: "no email" });

  await sendEmail({
    to: order.email,
    subject: `Order ${order.id} — ${status}`,
    html: orderStatusEmail(order, status),
  }).catch((err) => console.error("[/api/order-status] email:", err));
  return Response.json({ ok: true });
}
