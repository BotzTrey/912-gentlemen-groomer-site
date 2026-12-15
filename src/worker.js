// The 912 Gentlemen Groomer: booking API + static site (Cloudflare Worker with static assets)
//
// Routes
//   GET  /api/slots?date=YYYY-MM-DD   -> { taken:[{start,mins}] }   (no customer info)
//   POST /api/book                    -> stores booking in KV, emails the shop
//   GET  /api/admin/bookings?from=YYYY-MM-DD&days=14   (header x-admin-key) -> bookings
//   POST /api/admin/cancel { date, id }                (header x-admin-key)
//
// Bindings (wrangler.jsonc): BOOKINGS (KV), ASSETS (static), SEND_EMAIL (optional),
// vars SHOP_EMAIL / FROM_EMAIL, secret ADMIN_KEY.

// Keep in sync with SHOP in public/index.html
const SERVICES = {
  haircut: { name: "Haircut",                   mins: 45, price: 35 },
  special: { name: "The Special: Full Service", mins: 90, price: 65 },
  kids:    { name: "Kids Cut",                  mins: 30, price: 25 },
};
const HOURS = { 0: null, 1: ["09:00", "18:00"], 2: ["09:00", "18:00"], 3: ["09:00", "18:00"], 4: ["09:00", "18:00"], 5: ["09:00", "18:00"], 6: ["08:00", "14:00"] };
const DAYS_AHEAD = 21;
const STEP = 15;
const TZ = "America/New_York";

const json = (data, status = 200) =>
  new Response(JSON.stringify(data), { status, headers: { "content-type": "application/json", "cache-control": "no-store" } });
const toMin = (t) => { const [h, m] = t.split(":").map(Number); return h * 60 + m; };
const nice = (t) => { let [h, m] = t.split(":").map(Number); const ap = h >= 12 ? "PM" : "AM"; h = h % 12 || 12; return `${h}:${String(m).padStart(2, "0")} ${ap}`; };

function shopNow() {
  const p = Object.fromEntries(new Intl.DateTimeFormat("en-CA", { timeZone: TZ, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" })
    .formatToParts(new Date()).map((x) => [x.type, x.value]));
  return { date: `${p.year}-${p.month}-${p.day}`, mins: +p.hour * 60 + +p.minute };
}
const dow = (date) => { const [y, m, d] = date.split("-").map(Number); return new Date(Date.UTC(y, m - 1, d)).getUTCDay(); };
const daysBetween = (a, b) => Math.round((Date.parse(b) - Date.parse(a)) / 864e5);
const validDate = (s) => /^\d{4}-\d{2}-\d{2}$/.test(s) && !isNaN(Date.parse(s));

async function getDay(env, date) { return (await env.BOOKINGS.get(`day:${date}`, "json")) || []; }
async function putDay(env, date, list) {
  await env.BOOKINGS.put(`day:${date}`, JSON.stringify(list), { expirationTtl: 60 * 60 * 24 * 120 }); // keep ~4 months
}

async function sendEmail(env, subject, text, replyTo) {
  if (!env.SEND_EMAIL || !env.SHOP_EMAIL || !env.FROM_EMAIL) return;
  try {
    const { EmailMessage } = await import("cloudflare:email");
    const raw = [
      `From: "912 Gentlemen Groomer Website" <${env.FROM_EMAIL}>`,
      `To: <${env.SHOP_EMAIL}>`,
      replyTo ? `Reply-To: <${replyTo}>` : null,
      `Subject: ${subject}`,
      `Message-ID: <${crypto.randomUUID()}@${env.FROM_EMAIL.split("@")[1]}>`,
      `Date: ${new Date().toUTCString()}`,
      "MIME-Version: 1.0",
      "Content-Type: text/plain; charset=utf-8",
      "",
      text,
    ].filter((l) => l !== null).join("\r\n");
    await env.SEND_EMAIL.send(new EmailMessage(env.FROM_EMAIL, env.SHOP_EMAIL, raw));
  } catch (e) {
    console.log("email failed", e && e.message);
  }
}

async function slots(url, env) {
  const date = url.searchParams.get("date") || "";
  if (!validDate(date)) return json({ error: "Bad date" }, 400);
  const list = await getDay(env, date);
  return json({ taken: list.map((b) => ({ start: b.time, mins: b.mins })) });
}

async function book(req, env, ctx) {
  let b;
  try { b = await req.json(); } catch { return json({ error: "Bad request." }, 400); }
  if (b.website) return json({ ok: true }); // honeypot: pretend success for bots

  const svc = SERVICES[b.service];
  const name = String(b.name || "").trim().slice(0, 80);
  const phone = String(b.phone || "").trim().slice(0, 20);
  const email = String(b.email || "").trim().slice(0, 120);
  const notes = String(b.notes || "").trim().slice(0, 400);
  const { date, time } = b;

  if (!svc) return json({ error: "Pick a service." }, 400);
  if (!validDate(date) || !/^\d{2}:\d{2}$/.test(time || "")) return json({ error: "Pick a day and time." }, 400);
  if (name.length < 2) return json({ error: "Please enter your name." }, 400);
  const digits = phone.replace(/\D/g, "");
  if (digits.length < 10 || digits.length > 11) return json({ error: "Please enter a valid phone number." }, 400);
  if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return json({ error: "That email doesn't look right." }, 400);

  const now = shopNow();
  const ahead = daysBetween(now.date, date);
  if (ahead < 0 || ahead > DAYS_AHEAD) return json({ error: "That day isn't open for booking." }, 400);
  const h = HOURS[dow(date)];
  const start = toMin(time), end = start + svc.mins;
  if (!h || start < toMin(h[0]) || end > toMin(h[1]) || (start - toMin(h[0])) % STEP) return json({ error: "That time isn't available." }, 400);
  if (ahead === 0 && start < now.mins + 30) return json({ error: "That time has passed." }, 400);

  // simple per-phone rate limit: max 3 bookings per day per phone
  const list = await getDay(env, date);
  if (list.filter((x) => x.phone.replace(/\D/g, "").endsWith(digits.slice(-10))).length >= 3)
    return json({ error: "You already have bookings that day." }, 429);
  if (list.some((x) => start < toMin(x.time) + x.mins && end > toMin(x.time))) return json({ error: "Taken" }, 409);

  const rec = { id: crypto.randomUUID().slice(0, 8), service: b.service, serviceName: svc.name, mins: svc.mins, price: svc.price,
    date, time, name, phone, email, notes, created: new Date().toISOString() };
  list.push(rec);
  list.sort((a, b) => toMin(a.time) - toMin(b.time));
  await putDay(env, date, list);

  // re-read to catch a near-simultaneous double booking (KV is eventually consistent; volume is low)
  const check = await getDay(env, date);
  const clash = check.find((x) => x.id !== rec.id && start < toMin(x.time) + x.mins && end > toMin(x.time) && x.created < rec.created);
  if (clash) { await putDay(env, date, check.filter((x) => x.id !== rec.id)); return json({ error: "Taken" }, 409); }

  const [y, m, d] = date.split("-").map(Number);
  const when = new Date(Date.UTC(y, m - 1, d)).toLocaleDateString("en-US", { weekday: "long", month: "long", day: "numeric", timeZone: "UTC" });
  ctx.waitUntil(sendEmail(env, `New booking: ${name}, ${when} at ${nice(time)}`,
    `New appointment booked on the website\n\n` +
    `Service: ${svc.name} (${svc.mins} min, $${svc.price})\nWhen:    ${when} at ${nice(time)}\n\n` +
    `Name:    ${name}\nPhone:   ${phone}\nEmail:   ${email || "-"}\nNotes:   ${notes || "-"}\n\nBooking ID: ${rec.id}`,
    email || null));

  return json({ ok: true, id: rec.id });
}

function authed(req, env) { return env.ADMIN_KEY && req.headers.get("x-admin-key") === env.ADMIN_KEY; }

async function adminList(url, env) {
  const from = url.searchParams.get("from") || shopNow().date;
  const days = Math.min(+url.searchParams.get("days") || 14, 62);
  if (!validDate(from)) return json({ error: "Bad date" }, 400);
  const out = [];
  for (let i = 0; i < days; i++) {
    const dt = new Date(Date.parse(from) + i * 864e5).toISOString().slice(0, 10);
    const list = await getDay(env, dt);
    if (list.length) out.push({ date: dt, bookings: list });
  }
  return json({ days: out });
}

async function adminCancel(req, env) {
  const { date, id } = await req.json().catch(() => ({}));
  if (!validDate(date || "")) return json({ error: "Bad date" }, 400);
  const list = await getDay(env, date);
  await putDay(env, date, list.filter((x) => x.id !== id));
  return json({ ok: true });
}

export default {
  async fetch(req, env, ctx) {
    const url = new URL(req.url);
    const p = url.pathname;
    if (p === "/api/slots" && req.method === "GET") return slots(url, env);
    if (p === "/api/book" && req.method === "POST") return book(req, env, ctx);
    if (p.startsWith("/api/admin/")) {
      if (!authed(req, env)) return json({ error: "Wrong key" }, 401);
      if (p === "/api/admin/bookings" && req.method === "GET") return adminList(url, env);
      if (p === "/api/admin/cancel" && req.method === "POST") return adminCancel(req, env);
    }
    if (p.startsWith("/api/")) return json({ error: "Not found" }, 404);
    return env.ASSETS.fetch(req);
  },
};
