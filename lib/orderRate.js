// Best-effort per-instance limiter (see note in README).
const hits = new Map();
export function limited(key, max, windowMs, now = Date.now()) {
  const arr = (hits.get(key) || []).filter((t) => now - t < windowMs);
  if (arr.length >= max) { hits.set(key, arr); return true; }
  arr.push(now);
  hits.set(key, arr);
  return false;
}
export function resetLimits() { hits.clear(); }
export function ipOf(req) {
  return (req.headers.get("x-forwarded-for") || "").split(",")[0].trim().slice(0, 64) || "unknown";
}
