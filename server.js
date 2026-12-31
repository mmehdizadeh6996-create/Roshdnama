// رشدینک - بک‌اند: تحلیل سایت، پرداخت، داشبورد مشتری، پنل ادمین
const express = require('express');
const cors = require('cors');
const path = require('path');
const cookieParser = require('cookie-parser');
const jwt = require('jsonwebtoken');
const { Pool } = require('pg');
const crypto = require('crypto');

const app = express();
const IS_PROD = process.env.NODE_ENV === 'production' || !!process.env.RENDER;
app.set('trust proxy', 1);
app.disable('x-powered-by');
// CORS فقط برای دامنه‌های مجاز (سایت خودش هم‌مبدأ است و به CORS نیاز ندارد)
const ALLOWED_ORIGINS = (process.env.ALLOWED_ORIGINS || process.env.APP_BASE_URL || process.env.SITE_URL || '')
  .split(',').map(x => x.trim().replace(/\/+$/, '')).filter(Boolean);
app.use(cors({ origin: (origin, cb) => cb(null, !origin || ALLOWED_ORIGINS.includes(origin)) }));
app.use((req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'SAMEORIGIN');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
  if (IS_PROD) res.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
  next();
});
app.use(express.json({ limit: '100kb' }));
app.use(cookieParser());

// محدودکنندهٔ نرخ درخواست (در حافظه؛ برای یک نمونهٔ واحد کافی است)
const _hits = new Map();
function rateLimit(key, max, windowMs) {
  const now = Date.now();
  const h = (_hits.get(key) || []).filter(t => now - t < windowMs);
  if (h.length >= max) { _hits.set(key, h); return false; }
  h.push(now); _hits.set(key, h); return true;
}
setInterval(() => { const now = Date.now(); for (const [k, v] of _hits) if (!v.length || now - v[v.length - 1] > 3600e3) _hits.delete(k); }, 600e3).unref();
// IP واقعی کاربر: Render پشت Cloudflare است و تعداد hop ثابت نیست؛ هدر True-Client-IP توسط لبهٔ شبکه تنظیم می‌شود
const clientIp = req => String(req.headers['true-client-ip'] || req.headers['cf-connecting-ip'] || req.ip || '');
const isLoopback = ip => ip === '127.0.0.1' || ip === '::1' || ip === '::ffff:127.0.0.1';
// درخواست‌های داخلی (ربات‌ها از 127.0.0.1) از سقف IP معاف‌اند؛ ربات‌ها سقف خودشان را دارند
const limitByIp = (name, max, windowMs) => (req, res, next) => {
  const ip = clientIp(req);
  return isLoopback(ip) || rateLimit(`${name}:${ip}`, max, windowMs) ? next() : res.status(429).json({ error: 'تعداد درخواست‌ها زیاد است. کمی بعد دوباره امتحان کن.' });
};
function safeEqual(a, b) {
  const A = Buffer.from(String(a)), B = Buffer.from(String(b));
  return A.length === B.length && crypto.timingSafeEqual(A, B);
}

const ZIBAL_MERCHANT = process.env.ZIBAL_MERCHANT || '';
let SESSION_SECRET = process.env.SESSION_SECRET || '';
if (SESSION_SECRET.length < 32) {
  if (IS_PROD) { console.error('FATAL: SESSION_SECRET باید تنظیم شود (حداقل ۳۲ کاراکتر).'); process.exit(1); }
  SESSION_SECRET = crypto.randomBytes(32).toString('hex'); // فقط توسعه: با هر اجرا عوض می‌شود
}
const KAVENEGAR_API_KEY = process.env.KAVENEGAR_API_KEY || '';
const KAVENEGAR_TEMPLATE = process.env.KAVENEGAR_TEMPLATE || 'otp';
const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD || '';
const PSI_KEY = process.env.PSI_API_KEY || '';
const ANTHROPIC_API_KEY = process.env.ANTHROPIC_API_KEY || '';
// هوش مصنوعی: Gemini / Claude / OpenAI (هر کدام کلیدش تنظیم شده باشد) — تعریف در fulfil.js
async function callClaude(prompt, maxTokens) { return fulfil.callAI('', prompt, maxTokens || 1200); }

const PLANS = [
  { id: 'start', name: 'شروع', price: 9800000 },
  { id: 'growth', name: 'رشد', price: 24500000 },
  { id: 'scale', name: 'تسلط', price: 59000000 },
];

// الگوی آیتم‌های هر پلن: type = one_time | monthly | biweekly ، automation = ai | manual
const PLAN_ITEMS = {
  start: [
    { title: 'ممیزی کامل سئو فنی', type: 'one_time', automation: 'manual' },
    { title: 'تحقیق کلمات کلیدی تا ۳۰ عبارت', type: 'one_time', automation: 'manual' },
    { title: 'بهینه‌سازی on-page تا ۱۰ صفحه', type: 'one_time', automation: 'manual' },
    { title: '۲ محتوای سئوشده این ماه', type: 'monthly', automation: 'ai' },
    { title: 'گزارش عملکرد این ماه', type: 'monthly', automation: 'manual' },
  ],
  growth: [
    { title: 'ممیزی کامل سئو فنی', type: 'one_time', automation: 'manual' },
    { title: 'تحقیق کلمات کلیدی تا ۵۰ عبارت', type: 'one_time', automation: 'manual' },
    { title: 'بهینه‌سازی on-page کل سایت', type: 'one_time', automation: 'manual' },
    { title: 'بهبود سرعت و Core Web Vitals', type: 'one_time', automation: 'manual' },
    { title: 'سئو محلی و ثبت گوگل مپ', type: 'one_time', automation: 'manual' },
    { title: '۸ محتوای تخصصی این ماه', type: 'monthly', automation: 'ai' },
    { title: 'برنامه‌ی لینک‌سازی داخلی سایت این ماه', type: 'monthly', automation: 'ai' },
    { title: 'گزارش عملکرد این ماه', type: 'monthly', automation: 'manual' },
    { title: 'جلسه‌ی استراتژی', type: 'biweekly', automation: 'ai' },
  ],
  scale: [
    { title: 'ممیزی کامل سئو فنی', type: 'one_time', automation: 'manual' },
    { title: 'بهینه‌سازی نرخ تبدیل (CRO)', type: 'one_time', automation: 'manual' },
    { title: '۲۰ محتوا و صفحه‌ی فرود این ماه', type: 'monthly', automation: 'ai' },
    { title: 'برنامه‌ی لینک‌سازی داخلی سایت این ماه', type: 'monthly', automation: 'ai' },
    { title: 'تحلیل رقبا این ماه', type: 'monthly', automation: 'ai' },
    { title: 'گزارش عملکرد این ماه', type: 'monthly', automation: 'manual' },
    { title: 'جلسه‌ی استراتژی', type: 'biweekly', automation: 'ai' },
  ],
};

function baseUrl(req) { return process.env.APP_BASE_URL || `${req.protocol}://${req.get('host')}`; }
function isValidPhone(p) { return /^09\d{9}$/.test(String(p || '').trim()); }
function isValidHost(h) { return /^([a-z0-9\u0600-\u06ff]([a-z0-9\u0600-\u06ff-]*[a-z0-9\u0600-\u06ff])?\.)+[a-z\u0600-\u06ff]{2,}$/i.test(h); }
const cleanHost = raw => String(raw || '').trim().replace(/^https?:\/\//i, '').replace(/^www\./i, '').split(/[\/?#]/)[0].toLowerCase();
const fail = (res, err) => { console.error(err); res.status(500).json({ error: 'خطای سرور.' }); };

/* ---------- دیتابیس ---------- */
const pool = new Pool({ connectionString: process.env.DATABASE_URL, ssl: process.env.DATABASE_URL ? { rejectUnauthorized: false } : undefined });
async function initDb() {
  if (!process.env.DATABASE_URL) return;
  await pool.query(`
    CREATE TABLE IF NOT EXISTS users (
      id SERIAL PRIMARY KEY, phone VARCHAR(15) UNIQUE NOT NULL, site_url VARCHAR(255),
      created_at TIMESTAMPTZ DEFAULT now()
    );
    CREATE TABLE IF NOT EXISTS orders (
      id SERIAL PRIMARY KEY, user_id INTEGER REFERENCES users(id), plan_id VARCHAR(20) NOT NULL,
      plan_name VARCHAR(50) NOT NULL, cycle INTEGER NOT NULL, amount_toman BIGINT NOT NULL,
      status VARCHAR(20) DEFAULT 'pending', track_id VARCHAR(50), ref_number VARCHAR(50),
      created_at TIMESTAMPTZ DEFAULT now()
    );
    CREATE TABLE IF NOT EXISTS analyses (
      id SERIAL PRIMARY KEY, user_id INTEGER REFERENCES users(id), host VARCHAR(255) NOT NULL,
      scores JSONB, vitals JSONB, issues JSONB, created_at TIMESTAMPTZ DEFAULT now()
    );
    CREATE TABLE IF NOT EXISTS content_requests (
      id SERIAL PRIMARY KEY, user_id INTEGER REFERENCES users(id), topic VARCHAR(255) NOT NULL,
      keywords VARCHAR(255), status VARCHAR(20) DEFAULT 'queued', result TEXT, created_at TIMESTAMPTZ DEFAULT now()
    );
    CREATE TABLE IF NOT EXISTS tickets (
      id SERIAL PRIMARY KEY, user_id INTEGER REFERENCES users(id), subject VARCHAR(120) NOT NULL,
      status VARCHAR(20) DEFAULT 'open', created_at TIMESTAMPTZ DEFAULT now()
    );
    CREATE TABLE IF NOT EXISTS ticket_messages (
      id SERIAL PRIMARY KEY, ticket_id INTEGER REFERENCES tickets(id), sender VARCHAR(10) NOT NULL,
      body TEXT NOT NULL, created_at TIMESTAMPTZ DEFAULT now()
    );
    CREATE TABLE IF NOT EXISTS discounts (
      id SERIAL PRIMARY KEY, code VARCHAR(30) UNIQUE NOT NULL, percent INTEGER NOT NULL,
      plan_id VARCHAR(20), active BOOLEAN DEFAULT true, expires_at TIMESTAMPTZ NOT NULL,
      max_uses INTEGER, used_count INTEGER DEFAULT 0, created_at TIMESTAMPTZ DEFAULT now()
    );
    ALTER TABLE orders ADD COLUMN IF NOT EXISTS discount_code VARCHAR(30);
    CREATE TABLE IF NOT EXISTS settings (key VARCHAR(50) PRIMARY KEY, value TEXT);
    CREATE TABLE IF NOT EXISTS deliverables (
      id SERIAL PRIMARY KEY, order_id INTEGER REFERENCES orders(id), user_id INTEGER REFERENCES users(id),
      title VARCHAR(255) NOT NULL, item_type VARCHAR(20) NOT NULL, automation VARCHAR(10) NOT NULL,
      period_index INTEGER NOT NULL, status VARCHAR(20) DEFAULT 'pending', result TEXT,
      created_at TIMESTAMPTZ DEFAULT now(), updated_at TIMESTAMPTZ DEFAULT now()
    );
  `);
}
const fulfil = require('./fulfil')({ pool, getPSI });
initDb().then(() => fulfil.init()).then(() => fulfil.start()).catch(err => console.error('DB init error:', err));

async function findOrCreateUser(phone) {
  const found = await pool.query('SELECT * FROM users WHERE phone=$1', [phone]);
  if (found.rows[0]) return found.rows[0];
  const created = await pool.query('INSERT INTO users(phone) VALUES($1) RETURNING *', [phone]);
  return created.rows[0];
}
function setSessionCookie(res, user) {
  const token = jwt.sign({ uid: user.id, phone: user.phone }, SESSION_SECRET, { expiresIn: '30d' });
  res.cookie('session', token, { httpOnly: true, secure: true, sameSite: 'lax', maxAge: 30 * 24 * 3600 * 1000 });
}
function getSessionUser(req) {
  try { return jwt.verify(req.cookies?.session, SESSION_SECRET); } catch (e) { return null; }
}
function requireAuth(req, res, next) {
  const s = getSessionUser(req);
  if (!s) return res.status(401).json({ error: 'وارد نشده‌اید.' });
  req.session = s; next();
}
function setAdminCookie(res) {
  const token = jwt.sign({ admin: true }, SESSION_SECRET, { expiresIn: '7d' });
  res.cookie('admin_session', token, { httpOnly: true, secure: true, sameSite: 'strict', maxAge: 7 * 24 * 3600 * 1000 });
}
function requireAdmin(req, res, next) {
  try {
    const t = jwt.verify(req.cookies?.admin_session, SESSION_SECRET);
    if (!t.admin) throw new Error('not admin');
    next();
  } catch (e) { res.status(401).json({ error: 'وارد نشده‌اید.' }); }
}

/* ---------- ورود با کد پیامکی (مشتری) ---------- */
const otpStore = new Map();
app.post('/api/auth/otp/request', async (req, res) => {
  const phone = String(req.body?.phone || '').trim();
  if (!isValidPhone(phone)) return res.status(400).json({ error: 'شماره موبایل معتبر نیست.' });
  if (!rateLimit(`otp-ip:${clientIp(req)}`, 60, 3600e3) || !rateLimit(`otp-ph:${phone}`, 5, 3600e3))
    return res.status(429).json({ error: 'تعداد درخواست کد زیاد است. بعداً دوباره امتحان کن.' });
  const prev = otpStore.get(phone);
  if (prev && prev.sentAt && Date.now() - prev.sentAt < 60 * 1000)
    return res.status(429).json({ error: 'کمی صبر کن و بعد دوباره کد بگیر.' });
  const code = String(crypto.randomInt(100000, 1000000));
  otpStore.set(phone, { code, expires: Date.now() + 2 * 60 * 1000, sentAt: Date.now(), tries: 0 });
  if (!KAVENEGAR_API_KEY) {
    // کد فقط در حالت توسعهٔ صریح (ALLOW_DEV_OTP=1) در پاسخ برمی‌گردد؛ در تولید هرگز
    if (process.env.ALLOW_DEV_OTP === '1' && !IS_PROD) return res.json({ ok: true, dev: true, devCode: code });
    otpStore.delete(phone);
    return res.status(503).json({ error: 'سرویس پیامک هنوز تنظیم نشده است.' });
  }
  try {
    const url = `https://api.kavenegar.com/v1/${encodeURIComponent(KAVENEGAR_API_KEY)}/verify/lookup.json?receptor=${encodeURIComponent(phone)}&token=${encodeURIComponent(code)}&template=${encodeURIComponent(KAVENEGAR_TEMPLATE)}`;
    const kRes = await fetch(url);
    const kData = await kRes.json();
    if (kData.return && kData.return.status !== 200) {
      console.error('Kavenegar error:', JSON.stringify(kData));
      return res.status(502).json({ error: 'ارسال پیامک ناموفق بود.' });
    }
    res.json({ ok: true });
  } catch (err) { console.error(err); res.status(500).json({ error: 'خطا در ارسال کد.' }); }
});
app.post('/api/auth/otp/verify', async (req, res) => {
  const phone = String(req.body?.phone || '').trim();
  const code = String(req.body?.code || '').trim();
  if (!rateLimit(`otpv-ip:${clientIp(req)}`, 60, 3600e3)) return res.status(429).json({ error: 'تلاش‌های زیاد. بعداً دوباره امتحان کن.' });
  const entry = otpStore.get(phone);
  if (!entry || entry.expires < Date.now()) return res.status(400).json({ error: 'کد منقضی شده. دوباره درخواست بده.' });
  entry.tries = (entry.tries || 0) + 1;
  if (entry.tries > 5) { otpStore.delete(phone); return res.status(429).json({ error: 'تلاش‌های زیاد. کد جدید بگیر.' }); }
  if (!safeEqual(entry.code, code)) return res.status(400).json({ error: 'کد وارد شده اشتباه است.' });
  otpStore.delete(phone);
  try { const user = await findOrCreateUser(phone); setSessionCookie(res, user); res.json({ ok: true, phone: user.phone }); }
  catch (err) { fail(res, err); }
});
app.post('/api/auth/logout', (req, res) => { res.clearCookie('session'); res.json({ ok: true }); });

/* ---------- ورود ادمین ---------- */
app.post('/api/admin/login', (req, res) => {
  if (!rateLimit(`admin-ip:${clientIp(req)}`, 8, 15 * 60e3)) return res.status(429).json({ error: 'تلاش‌های زیاد. ۱۵ دقیقه بعد دوباره امتحان کن.' });
  if (!ADMIN_PASSWORD || !safeEqual(req.body?.password ?? '', ADMIN_PASSWORD)) return res.status(401).json({ error: 'رمز اشتباه است.' });
  setAdminCookie(res); res.json({ ok: true });
});
app.post('/api/admin/logout', (req, res) => { res.clearCookie('admin_session'); res.json({ ok: true }); });
app.get('/api/admin/me', requireAdmin, (req, res) => res.json({ ok: true }));

/* ---------- برنامهی تحویل خودکار بعد از پرداخت موفق: fulfil.js ---------- */

/* ---------- خلاصه و بخش‌های داشبورد مشتری ---------- */
const PLAN_LIMITS = { start: { content: 2, analyses: 10 }, growth: { content: 8, analyses: 30 }, scale: { content: 20, analyses: 100 } };
async function getActivePlan(uid) {
  const r = await pool.query(`SELECT id, plan_id, plan_name, cycle, created_at, created_at + make_interval(months => cycle) AS expires_at
    FROM orders WHERE user_id=$1 AND status='paid' AND created_at + make_interval(months => cycle) > now()
    ORDER BY created_at DESC LIMIT 1`, [uid]);
  return r.rows[0] || null;
}
async function monthlyUsage(uid) {
  const q = t => pool.query(`SELECT count(*)::int AS n FROM ${t} WHERE user_id=$1 AND created_at >= date_trunc('month', now())`, [uid]);
  const [c, a] = await Promise.all([q('content_requests'), q('analyses')]);
  return { content: c.rows[0].n, analyses: a.rows[0].n };
}

app.get('/api/dashboard/summary', requireAuth, async (req, res) => {
  try {
    const uid = req.session.uid;
    const u = (await pool.query('SELECT phone, site_url, created_at FROM users WHERE id=$1', [uid])).rows[0];
    const plan = await getActivePlan(uid);
    const orders = (await pool.query('SELECT id, plan_name, cycle, amount_toman, status, ref_number, created_at FROM orders WHERE user_id=$1 ORDER BY created_at DESC', [uid])).rows;
    res.json({ phone: u.phone, site_url: u.site_url, member_since: u.created_at, plan, limits: plan ? PLAN_LIMITS[plan.plan_id] : null, usage: await monthlyUsage(uid), orders });
  } catch (e) { fail(res, e); }
});
app.post('/api/dashboard/profile', requireAuth, async (req, res) => {
  const host = cleanHost(req.body?.site_url);
  if (host && !isValidHost(host)) return res.status(400).json({ error: 'آدرس سایت معتبر نیست.' });
  try {
    await pool.query('UPDATE users SET site_url=$1 WHERE id=$2', [host || null, req.session.uid]);
    if (host) fulfil.armSite(req.session.uid).then(() => fulfil.tick()).catch(e => console.error('arm error', e.message));
    res.json({ ok: true, site_url: host });
  } catch (e) { fail(res, e); }
});

async function guardPlan(req, res, kind) {
  const plan = await getActivePlan(req.session.uid);
  if (!plan) { res.status(403).json({ error: 'برای استفاده از این بخش باید پلن فعال داشته باشی.' }); return null; }
  const usage = await monthlyUsage(req.session.uid);
  if (usage[kind] >= PLAN_LIMITS[plan.plan_id][kind]) { res.status(429).json({ error: 'سهمیه‌ی این ماه پلنت تمام شده است.' }); return null; }
  return plan;
}

app.get('/api/dashboard/analyses', requireAuth, async (req, res) => {
  try { res.json((await pool.query('SELECT id, host, scores, vitals, issues, created_at FROM analyses WHERE user_id=$1 ORDER BY created_at DESC LIMIT 30', [req.session.uid])).rows); } catch (e) { fail(res, e); }
});
app.post('/api/dashboard/analyses', requireAuth, async (req, res) => {
  try {
    if (!(await guardPlan(req, res, 'analyses'))) return;
    let host = cleanHost(req.body?.domain);
    if (!host) host = (await pool.query('SELECT site_url FROM users WHERE id=$1', [req.session.uid])).rows[0].site_url || '';
    if (!host || !isValidHost(host)) return res.status(400).json({ error: 'اول آدرس سایتت را در بخش حساب ثبت کن.' });
    const r = await getPSI(`https://${host}`, 'mobile');
    const ins = await pool.query('INSERT INTO analyses(user_id, host, scores, vitals, issues) VALUES($1,$2,$3,$4,$5) RETURNING id, host, scores, vitals, issues, created_at',
      [req.session.uid, host, JSON.stringify(r.scores), JSON.stringify(r.vitals), JSON.stringify(r.topIssues)]);
    res.json(ins.rows[0]);
  } catch (e) { console.error(e); res.status(502).json({ error: 'بررسی سایت ناموفق بود. کمی بعد دوباره امتحان کن.' }); }
});

app.get('/api/dashboard/content', requireAuth, async (req, res) => {
  try { res.json((await pool.query('SELECT id, topic, keywords, status, result, created_at FROM content_requests WHERE user_id=$1 ORDER BY created_at DESC', [req.session.uid])).rows); } catch (e) { fail(res, e); }
});
app.post('/api/dashboard/content', requireAuth, async (req, res) => {
  try {
    const topic = String(req.body?.topic || '').trim(), keywords = String(req.body?.keywords || '').trim().slice(0, 255);
    if (topic.length < 3 || topic.length > 255) return res.status(400).json({ error: 'موضوع باید بین ۳ تا ۲۵۵ کاراکتر باشد.' });
    if (!(await guardPlan(req, res, 'content'))) return;
    const row = (await pool.query('INSERT INTO content_requests(user_id, topic, keywords) VALUES($1,$2,$3) RETURNING *', [req.session.uid, topic, keywords])).rows[0];
    if (fulfil.aiConfigured()) {
      try {
        const text = await callClaude(`یک مقاله‌ی سئوشده و کامل به زبان فارسی درباره‌ی موضوع «${topic}» بنویس. کلمات کلیدی هدف: ${keywords || '—'}. مقاله باید حداقل ۵۰۰ کلمه، ساختارمند با زیرتیتر، طبیعی و آماده‌ی انتشار در وبلاگ باشد. فقط متن نهایی مقاله را بنویس، بدون توضیح اضافه.`, 2200);
        const upd = await pool.query('UPDATE content_requests SET status=$1, result=$2 WHERE id=$3 RETURNING *', ['done', text, row.id]);
        return res.json(upd.rows[0]);
      } catch (e) { console.error('AI content error:', e.message); }
    }
    res.json(row);
  } catch (e) { fail(res, e); }
});

app.get('/api/dashboard/tickets', requireAuth, async (req, res) => {
  try {
    const t = (await pool.query('SELECT id, subject, status, created_at FROM tickets WHERE user_id=$1 ORDER BY created_at DESC', [req.session.uid])).rows;
    const m = t.length ? (await pool.query('SELECT ticket_id, sender, body, created_at FROM ticket_messages WHERE ticket_id = ANY($1::int[]) ORDER BY created_at ASC', [t.map(x => x.id)])).rows : [];
    res.json(t.map(x => ({ ...x, messages: m.filter(y => y.ticket_id === x.id) })));
  } catch (e) { fail(res, e); }
});
app.post('/api/dashboard/tickets', requireAuth, async (req, res) => {
  try {
    const subject = String(req.body?.subject || '').trim(), body = String(req.body?.body || '').trim();
    if (subject.length < 3 || subject.length > 120 || body.length < 3 || body.length > 2000) return res.status(400).json({ error: 'موضوع و متن پیام را کامل بنویس.' });
    const t = (await pool.query('INSERT INTO tickets(user_id, subject) VALUES($1,$2) RETURNING id', [req.session.uid, subject])).rows[0];
    await pool.query('INSERT INTO ticket_messages(ticket_id, sender, body) VALUES($1,$2,$3)', [t.id, 'user', body]);
    res.json({ ok: true, id: t.id });
  } catch (e) { fail(res, e); }
});
app.post('/api/dashboard/tickets/:id/messages', requireAuth, async (req, res) => {
  try {
    const body = String(req.body?.body || '').trim();
    if (body.length < 1 || body.length > 2000) return res.status(400).json({ error: 'متن پیام معتبر نیست.' });
    const own = await pool.query('SELECT id FROM tickets WHERE id=$1 AND user_id=$2', [Number(req.params.id), req.session.uid]);
    if (!own.rows[0]) return res.status(404).json({ error: 'تیکت پیدا نشد.' });
    await pool.query('INSERT INTO ticket_messages(ticket_id, sender, body) VALUES($1,$2,$3)', [own.rows[0].id, 'user', body]);
    await pool.query("UPDATE tickets SET status='open' WHERE id=$1", [own.rows[0].id]);
    res.json({ ok: true });
  } catch (e) { fail(res, e); }
});

/* ---------- برنامه‌ی اجرا (تحویل‌ها) — مشتری ---------- */
app.get('/api/dashboard/plan', requireAuth, async (req, res) => {
  try {
    res.json(await fulfil.planRows(req.session.uid));
  } catch (e) { fail(res, e); }
});
app.get('/api/dashboard/deliverables/:id/view', requireAuth, (req, res) => fulfil.serveDocument(req, res).catch(e => fail(res, e)));

/* ---------- پنل ادمین ---------- */
app.get('/api/admin/overview', requireAdmin, async (req, res) => {
  try {
    const orders = (await pool.query(`SELECT o.id, o.plan_name, o.cycle, o.status, o.amount_toman, o.created_at, u.phone, u.id AS user_id
      FROM orders o JOIN users u ON u.id=o.user_id ORDER BY o.created_at DESC LIMIT 100`)).rows;
    const pendingDeliverables = (await pool.query(`SELECT count(*)::int AS n FROM deliverables WHERE status != 'done'`)).rows[0].n;
    const openTickets = (await pool.query(`SELECT count(*)::int AS n FROM tickets WHERE status='open'`)).rows[0].n;
    res.json({ orders, pendingDeliverables, openTickets });
  } catch (e) { fail(res, e); }
});
app.get('/api/admin/deliverables', requireAdmin, async (req, res) => {
  try {
    const status = req.query.status;
    const rows = (await pool.query(`SELECT d.id, d.title, d.item_type, d.automation, d.period_index, d.status, d.result, d.created_at, u.phone, d.order_id, d.kind, d.due_at, d.attempts, d.last_error
      FROM deliverables d JOIN users u ON u.id=d.user_id ${status ? 'WHERE d.status=$1' : ''} ORDER BY d.created_at ASC LIMIT 300`, status ? [status] : [])).rows;
    res.json(rows);
  } catch (e) { fail(res, e); }
});
app.post('/api/admin/deliverables/:id', requireAdmin, async (req, res) => {
  try {
    const status = String(req.body?.status || '');
    if (!['pending', 'in_progress', 'done'].includes(status)) return res.status(400).json({ error: 'وضعیت نامعتبر است.' });
    const result = req.body?.result != null ? String(req.body.result).slice(0, 5000) : null;
    await pool.query('UPDATE deliverables SET status=$1, result=COALESCE($2, result), updated_at=now() WHERE id=$3', [status, result, req.params.id]);
    res.json({ ok: true });
  } catch (e) { fail(res, e); }
});
app.post('/api/admin/deliverables/:id/generate', requireAdmin, async (req, res) => {
  try {
    if (!fulfil.aiConfigured()) return res.status(500).json({ error: 'کلید هوش مصنوعی هنوز تنظیم نشده است.' });
    const d = (await pool.query('SELECT d.*, u.site_url FROM deliverables d JOIN users u ON u.id=d.user_id WHERE d.id=$1', [req.params.id])).rows[0];
    if (!d) return res.status(404).json({ error: 'آیتم پیدا نشد.' });
    if (d.automation !== 'ai') return res.status(400).json({ error: 'این آیتم خودکار نیست.' });
    const site = d.site_url || 'سایت مشتری';
    let prompt;
    if (d.title.includes('محتوا')) {
      const n = (d.title.match(/\d+/) || [])[0] || '5';
      prompt = `برای سایت ${site}، ${n} موضوع مقاله‌ی سئوشده‌ی جذاب و متفاوت به فارسی پیشنهاد بده. برای هر موضوع یک عنوان و یک خط توضیح کوتاه بنویس. فقط لیست شماره‌گذاری‌شده را برگردان.`;
    } else if (d.title.includes('لینک‌سازی داخلی')) {
      prompt = `برای سایت ${site} یک برنامه‌ی لینک‌سازی داخلی این ماه به فارسی بنویس: چند پیشنهاد مشخص که کدام نوع صفحات باید به کدام صفحات لینک داخلی بدهند و چرا. مختصر و عملی، به‌صورت لیست.`;
    } else if (d.title.includes('تحلیل رقبا')) {
      prompt = `یک چارچوب تحلیل رقبا برای کسب‌وکاری با سایت ${site} به فارسی بنویس: چه معیارهایی (کلمات کلیدی، محتوا، بک‌لینک، سرعت) باید بررسی شود و چطور از روی آن‌ها نتیجه گرفت. چون به داده‌ی زنده‌ی رقبا دسترسی مستقیم نداری، این را به‌عنوان چارچوب و روش تحلیل ارائه بده، نه با اعداد ساختگی.`;
    } else if (d.title.includes('استراتژی')) {
      prompt = `یک گزارش استراتژی سئوی دو هفته‌ای برای سایت ${site} به فارسی بنویس: ۳ تا ۵ اقدام اولویت‌دار برای دو هفته‌ی آینده، با یک دلیل کوتاه برای هرکدام.`;
    } else {
      prompt = `یک گزارش کوتاه و عملی درباره‌ی «${d.title}» برای سایت ${site} به فارسی بنویس.`;
    }
    const text = await callClaude(prompt, 1500);
    const upd = await pool.query('UPDATE deliverables SET status=$1, result=$2, updated_at=now() WHERE id=$3 RETURNING id, title, item_type, automation, period_index, status, result', ['done', text, d.id]);
    res.json(upd.rows[0]);
  } catch (e) { console.error(e); res.status(500).json({ error: 'تولید با هوش مصنوعی ناموفق بود.', detail: e.message }); }
});
app.post('/api/admin/deliverables/:id/retry', requireAdmin, async (req, res) => {
  try { const n = await fulfil.retry(Number(req.params.id) || 0); fulfil.tick().catch(() => {}); res.json({ ok: n > 0 }); } catch (e) { fail(res, e); }
});
app.get('/api/admin/tickets', requireAdmin, async (req, res) => {
  try {
    const t = (await pool.query(`SELECT t.id, t.subject, t.status, t.created_at, u.phone FROM tickets t JOIN users u ON u.id=t.user_id ORDER BY t.created_at DESC LIMIT 200`)).rows;
    const m = t.length ? (await pool.query('SELECT ticket_id, sender, body, created_at FROM ticket_messages WHERE ticket_id = ANY($1::int[]) ORDER BY created_at ASC', [t.map(x => x.id)])).rows : [];
    res.json(t.map(x => ({ ...x, messages: m.filter(y => y.ticket_id === x.id) })));
  } catch (e) { fail(res, e); }
});
app.post('/api/admin/tickets/:id/reply', requireAdmin, async (req, res) => {
  try {
    const body = String(req.body?.body || '').trim();
    if (!body) return res.status(400).json({ error: 'متن پاسخ خالی است.' });
    await pool.query('INSERT INTO ticket_messages(ticket_id, sender, body) VALUES($1,$2,$3)', [req.params.id, 'support', body]);
    const close = req.body?.close ? "'closed'" : "'open'";
    await pool.query(`UPDATE tickets SET status=${close} WHERE id=$1`, [req.params.id]);
    res.json({ ok: true });
  } catch (e) { fail(res, e); }
});
app.get('/api/admin/content', requireAdmin, async (req, res) => {
  try {
    const rows = (await pool.query(`SELECT c.id, c.topic, c.keywords, c.status, c.result, c.created_at, u.phone
      FROM content_requests c JOIN users u ON u.id=c.user_id ORDER BY c.created_at ASC LIMIT 300`)).rows;
    res.json(rows);
  } catch (e) { fail(res, e); }
});
app.post('/api/admin/content/:id', requireAdmin, async (req, res) => {
  try {
    const status = String(req.body?.status || 'done');
    const result = req.body?.result != null ? String(req.body.result).slice(0, 20000) : null;
    await pool.query('UPDATE content_requests SET status=$1, result=COALESCE($2, result) WHERE id=$3', [status, result, req.params.id]);
    res.json({ ok: true });
  } catch (e) { fail(res, e); }
});

/* ---------- حالت تست (قیمت پلن شروع = ۱۰۰۰ تومان) ---------- */
const TEST_PRICE_TOMAN = 1000;
async function isTestMode() {
  const r = await pool.query("SELECT value FROM settings WHERE key='test_mode'");
  return r.rows[0]?.value === '1';
}
app.get('/api/config', async (req, res) => {
  try { res.json({ testMode: await isTestMode(), testPrice: TEST_PRICE_TOMAN }); } catch (e) { res.json({ testMode: false, testPrice: TEST_PRICE_TOMAN }); }
});
app.get('/api/admin/settings', requireAdmin, async (req, res) => {
  try { res.json({ testMode: await isTestMode(), testPrice: TEST_PRICE_TOMAN }); } catch (e) { fail(res, e); }
});
app.post('/api/admin/settings', requireAdmin, async (req, res) => {
  try {
    const on = req.body?.testMode ? '1' : '0';
    await pool.query("INSERT INTO settings(key,value) VALUES('test_mode',$1) ON CONFLICT (key) DO UPDATE SET value=EXCLUDED.value", [on]);
    res.json({ ok: true, testMode: on === '1' });
  } catch (e) { fail(res, e); }
});

/* ---------- کدهای تخفیف ---------- */
async function findValidDiscount(code, planId) {
  if (!code) return null;
  const r = await pool.query(
    `SELECT * FROM discounts WHERE code=$1 AND active=true AND expires_at > now() AND (max_uses IS NULL OR used_count < max_uses)`,
    [String(code).trim().toUpperCase()]
  );
  const d = r.rows[0];
  if (!d) return null;
  if (d.plan_id && d.plan_id !== planId) return null;
  return d;
}
app.get('/api/discounts/active', async (req, res) => {
  try {
    // کد اختصاصی کاربر (U-XXXXXX) فقط وقتی نشان داده می‌شود که با لینک ?code= آمده باشد؛ در بنر عمومی هرگز دیده نمی‌شود
    const personal = String(req.query.code || '').trim().toUpperCase().slice(0, 30);
    if (/^U-[A-Z0-9]{4,12}$/.test(personal)) {
      const p = await pool.query(
        `SELECT code, percent, plan_id, expires_at FROM discounts
         WHERE code=$1 AND active=true AND expires_at > now() AND (max_uses IS NULL OR used_count < max_uses)`, [personal]);
      if (p.rows[0]) return res.json(p.rows[0]);
    }
    const r = await pool.query(
      `SELECT code, percent, plan_id, expires_at FROM discounts
       WHERE active=true AND expires_at > now() AND (max_uses IS NULL OR used_count < max_uses) AND code NOT LIKE 'U-%'
       ORDER BY expires_at ASC LIMIT 1`
    );
    res.json(r.rows[0] || null);
  } catch (e) { fail(res, e); }
});

app.get('/api/admin/discounts', requireAdmin, async (req, res) => {
  try { res.json((await pool.query('SELECT * FROM discounts ORDER BY created_at DESC')).rows); } catch (e) { fail(res, e); }
});
app.post('/api/admin/discounts', requireAdmin, async (req, res) => {
  try {
    const code = String(req.body?.code || '').trim().toUpperCase();
    const percent = Number(req.body?.percent);
    const planId = req.body?.planId || null;
    const expiresAt = req.body?.expiresAt;
    const maxUses = req.body?.maxUses ? Number(req.body.maxUses) : null;
    if (!/^[A-Z0-9_-]{3,30}$/.test(code)) return res.status(400).json({ error: 'کد باید ۳ تا ۳۰ حرف انگلیسی بزرگ یا عدد باشد.' });
    if (!(percent > 0 && percent <= 90)) return res.status(400).json({ error: 'درصد تخفیف باید بین ۱ تا ۹۰ باشد.' });
    if (!expiresAt) return res.status(400).json({ error: 'تاریخ و ساعت انقضا را مشخص کن.' });
    if (planId && !PLANS.find(p => p.id === planId)) return res.status(400).json({ error: 'پلن نامعتبر است.' });
    const row = (await pool.query(
      'INSERT INTO discounts(code, percent, plan_id, expires_at, max_uses) VALUES($1,$2,$3,$4,$5) RETURNING *',
      [code, percent, planId, expiresAt, maxUses]
    )).rows[0];
    res.json(row);
  } catch (e) {
    if (String(e.message || '').includes('duplicate')) return res.status(400).json({ error: 'این کد قبلاً ثبت شده است.' });
    fail(res, e);
  }
});
app.post('/api/admin/discounts/:id', requireAdmin, async (req, res) => {
  try { await pool.query('UPDATE discounts SET active=$1 WHERE id=$2', [!!req.body?.active, req.params.id]); res.json({ ok: true }); } catch (e) { fail(res, e); }
});
app.delete('/api/admin/discounts/:id', requireAdmin, async (req, res) => {
  try { await pool.query('DELETE FROM discounts WHERE id=$1', [req.params.id]); res.json({ ok: true }); } catch (e) { fail(res, e); }
});

/* ---------- پرداخت (زیبال) ---------- */
app.post('/api/payment/request', limitByIp('pay', 60, 3600e3), async (req, res) => {
  try {
    if (!ZIBAL_MERCHANT) return res.status(500).json({ error: 'درگاه پرداخت هنوز تنظیم نشده است.' });
    const { planId, billing, phone, discountCode } = req.body || {};
    if (!isValidPhone(phone)) return res.status(400).json({ error: 'شماره موبایل معتبر نیست.' });
    const plan = PLANS.find(p => p.id === planId);
    if (!plan) return res.status(400).json({ error: 'پلن نامعتبر است.' });
    const cycle = Number(billing) === 3 ? 3 : 1;
    const testMode = plan.id === 'start' && await isTestMode();
    const monthly = testMode ? TEST_PRICE_TOMAN : (cycle === 3 ? Math.round((plan.price * 0.85) / 1000) * 1000 : plan.price);
    let amountToman = monthly * cycle;
    let appliedDiscount = null;
    if (discountCode && !testMode) {
      appliedDiscount = await findValidDiscount(discountCode, plan.id);
      if (appliedDiscount) amountToman = Math.round((amountToman * (1 - appliedDiscount.percent / 100)) / 1000) * 1000;
    }
    const amountRial = amountToman * 10;

    const user = await findOrCreateUser(String(phone).trim());
    const orderRow = await pool.query(
      'INSERT INTO orders(user_id, plan_id, plan_name, cycle, amount_toman, status, discount_code) VALUES($1,$2,$3,$4,$5,$6,$7) RETURNING id',
      [user.id, plan.id, plan.name, cycle, amountToman, 'pending', appliedDiscount ? appliedDiscount.code : null]
    );
    if (appliedDiscount) await pool.query('UPDATE discounts SET used_count = used_count + 1 WHERE id=$1', [appliedDiscount.id]);
    const orderId = String(orderRow.rows[0].id);
    const callbackUrl = `${baseUrl(req)}/api/payment/callback`;

    const zRes = await fetch('https://gateway.zibal.ir/v1/request', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ merchant: ZIBAL_MERCHANT, amount: amountRial, callbackUrl, orderId, description: `اشتراک پلن ${plan.name} - ${cycle} ماهه` }),
    });
    const zData = await zRes.json();
    if (zData.result !== 100) {
      console.error('Zibal request rejected:', JSON.stringify(zData));
      return res.status(502).json({ error: 'اتصال به درگاه پرداخت ناموفق بود.', detail: zData.message || zData.result });
    }
    await pool.query('UPDATE orders SET track_id=$1 WHERE id=$2', [zData.trackId, orderId]);
    res.json({ paymentUrl: `https://gateway.zibal.ir/start/${zData.trackId}` });
  } catch (err) { console.error(err); res.status(500).json({ error: 'خطای سرور در ایجاد پرداخت.' }); }
});

app.get('/api/payment/callback', async (req, res) => {
  // امنیت: تأیید همیشه با trackId ذخیره‌شدهٔ خود سفارش و مقایسهٔ مبلغ انجام می‌شود (نه مقدارِ ارسالی در URL)،
  // و فقط یک بار از pending/failed به paid می‌رود؛ پس نه سفارش ارزان‌تر جای گران‌تر تأیید می‌شود و نه تحویل تکراری رخ می‌دهد.
  const failRedirect = () => res.redirect('/dashboard.html?payment=failed');
  try {
    const orderId = String(req.query.orderId || '');
    if (!/^\d{1,12}$/.test(orderId)) return failRedirect();
    const order = (await pool.query('SELECT * FROM orders WHERE id=$1', [orderId])).rows[0];
    if (!order) return failRedirect();
    if (order.status === 'paid') return res.redirect('/dashboard.html?payment=success');
    if (!order.track_id) return failRedirect();
    if (String(req.query.success) !== '1') return failRedirect(); // وضعیت سفارش از روی URL تغییر نمی‌کند
    const vRes = await fetch('https://gateway.zibal.ir/v1/verify', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ merchant: ZIBAL_MERCHANT, trackId: order.track_id }),
    });
    const vData = await vRes.json();
    const amountOk = Number(vData.amount) === Number(order.amount_toman) * 10;
    if ((vData.result === 100 || vData.result === 201) && amountOk) {
      const upd = await pool.query("UPDATE orders SET status='paid', ref_number=$1 WHERE id=$2 AND status IN ('pending','failed') RETURNING id", [vData.refNumber || order.track_id, order.id]);
      if (upd.rowCount) {
        try { await fulfil.scheduleOrder(order.id, order.user_id, order.plan_id, order.cycle); fulfil.tick().catch(() => {}); } catch (e) { console.error('schedule error', e); }
        const userRes = await pool.query('SELECT * FROM users WHERE id=$1', [order.user_id]);
        if (userRes.rows[0]) setSessionCookie(res, userRes.rows[0]);
      }
      return res.redirect(`/dashboard.html?payment=success&ref=${encodeURIComponent(vData.refNumber || order.track_id)}`);
    }
    if (vData.result === 100 || vData.result === 201) console.error('Zibal amount mismatch for order', order.id, vData.amount, order.amount_toman);
    return failRedirect();
  } catch (err) { console.error(err); return failRedirect(); }
});

/* ---------- تحلیل عمومی سایت (صفحه‌ی اصلی) ---------- */
async function runPSI(url, strategy) {
  const endpoint = new URL('https://www.googleapis.com/pagespeedonline/v5/runPagespeed');
  endpoint.searchParams.set('url', url);
  endpoint.searchParams.set('strategy', strategy);
  ['performance', 'accessibility', 'best-practices', 'seo'].forEach(c => endpoint.searchParams.append('category', c));
  if (PSI_KEY) endpoint.searchParams.set('key', PSI_KEY);
  const res = await fetch(endpoint.toString());
  if (!res.ok) { const body = await res.text().catch(() => ''); throw new Error(`PageSpeed API error (${res.status}): ${body.slice(0, 300)}`); }
  const data = await res.json();
  const cats = data.lighthouseResult?.categories || {};
  const audits = data.lighthouseResult?.audits || {};
  const pct = v => (v == null ? null : Math.round(v * 100));
  return {
    strategy,
    scores: { performance: pct(cats.performance?.score), accessibility: pct(cats.accessibility?.score), bestPractices: pct(cats['best-practices']?.score), seo: pct(cats.seo?.score) },
    vitals: { lcp: audits['largest-contentful-paint']?.displayValue || null, cls: audits['cumulative-layout-shift']?.displayValue || null, tbt: audits['total-blocking-time']?.displayValue || null, fcp: audits['first-contentful-paint']?.displayValue || null },
    topIssues: Object.values(audits).filter(a => a.score !== null && a.score < 0.9 && a.details?.type === 'opportunity')
      .sort((a, b) => (b.details?.overallSavingsMs || 0) - (a.details?.overallSavingsMs || 0)).slice(0, 5).map(a => ({ title: a.title, description: a.description })),
  };
}
// وقتی این سرور روی میزبانی‌ای اجرا می‌شود که گوگل IP آن را مسدود می‌کند (مثلاً سرور داخل ایران)،
// PSI_PROXY_URL را به آدرس یک نمونه‌ی دیگر از همین سرویس که مشکلی با گوگل ندارد (مثلاً Render) تنظیم کن
// تا این سرور به‌جای تماس مستقیم با گوگل، از آن سرور واسطه کمک بگیرد.
const PSI_PROXY_URL = process.env.PSI_PROXY_URL || '';
const PSI_RELAY_KEY = process.env.PSI_RELAY_KEY || '';
async function fetchRelayOnce(url, strategy, timeoutMs) {
  const r = await fetch(`${PSI_PROXY_URL}/api/psi-relay?url=${encodeURIComponent(url)}&strategy=${strategy}`, {
    headers: PSI_RELAY_KEY ? { 'x-relay-key': PSI_RELAY_KEY } : {},
    signal: AbortSignal.timeout(timeoutMs),
  });
  const data = await r.json();
  if (!r.ok) throw new Error(data?.error || `خطای واسطه (${r.status})`);
  return data;
}
async function getPSI(url, strategy) {
  if (!PSI_PROXY_URL) return runPSI(url, strategy);
  // اتصال بین‌المللی گاهی کند است؛ با تایم‌اوت طولانی‌تر و یک تلاش مجدد امتحان می‌کنیم
  try {
    return await fetchRelayOnce(url, strategy, 45000);
  } catch (e1) {
    console.error('PSI relay attempt 1 failed:', e1.message);
    try {
      return await fetchRelayOnce(url, strategy, 45000);
    } catch (e2) {
      console.error('PSI relay attempt 2 failed:', e2.message);
      throw new Error('اتصال به سرویس واسطه‌ی تحلیل برقرار نشد (شبکه ناپایدار است). کمی بعد دوباره امتحان کن.');
    }
  }
}
app.get('/api/psi-relay', async (req, res) => {
  try {
    if (!PSI_RELAY_KEY) return res.status(404).json({ error: 'not found' }); // بدون کلید غیرفعال است
    if (!safeEqual(req.headers['x-relay-key'] || '', PSI_RELAY_KEY)) return res.status(401).json({ error: 'دسترسی مجاز نیست.' });
    const url = String(req.query.url || ''), strategy = req.query.strategy === 'desktop' ? 'desktop' : 'mobile';
    if (!url) return res.status(400).json({ error: 'آدرس ارسال نشده است.' });
    res.json(await runPSI(url, strategy));
  } catch (err) { console.error(err); res.status(502).json({ error: String(err.message || err) }); }
});
app.get('/api/health', (req, res) => res.json({ ok: true }));
app.post('/api/analyze', limitByIp('analyze', 30, 3600e3), async (req, res) => {
  try {
    let raw = String(req.body?.domain || '').trim();
    if (!raw) return res.status(400).json({ error: 'آدرس سایت ارسال نشده است.' });
    const hasProtocol = /^https?:\/\//i.test(raw);
    const host = raw.replace(/^https?:\/\//i, '').replace(/^www\./i, '').split(/[\/?#]/)[0];
    if (!isValidHost(host)) return res.status(400).json({ error: 'آدرس سایت معتبر نیست.' });
    const target = hasProtocol ? raw : `https://${host}`;
    const [mobile, desktop] = await Promise.all([getPSI(target, 'mobile'), getPSI(target, 'desktop')]);
    res.json({ host, target, mobile, desktop, fetchedAt: new Date().toISOString() });
  } catch (err) {
    console.error(err);
    res.status(502).json({ error: 'بررسی سایت با خطا مواجه شد. ممکن است سایت در دسترس نباشد یا سرویس گوگل موقتاً پاسخ ندهد.', detail: String(err.message || err) });
  }
});

/* ---------- سرو کردن فایل‌های استاتیک سایت ---------- */
app.get('/37110475.txt', (req, res) => res.type('text/plain').send('')); // تایید مالکیت دامنه برای ای‌نماد
app.get('/robots.txt', (req, res) => res.type('text/plain').send('User-agent: *\nDisallow: /api/\nDisallow: /admin.html\nDisallow: /dashboard.html\nSitemap: https://roshdink.ir/sitemap.xml\n'));
app.get('/sitemap.xml', (req, res) => res.type('application/xml').send('<?xml version="1.0" encoding="UTF-8"?><urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">' + ['', 'tahlil-site', 'seo-hooshmand'].map(p => '<url><loc>https://roshdink.ir/' + p + '</loc></url>').join('') + '</urlset>'));
for (const p of ['tahlil-site', 'seo-hooshmand']) app.get('/' + p, (req, res) => res.sendFile(path.join(__dirname, p + '.html')));
app.get('/', (req, res) => res.sendFile(path.join(__dirname, 'roshdnama.html')));
// فایل‌های سورس/تنظیمات هرگز از طریق وب سرو نمی‌شوند
const BLOCKED = /^\/(?:server|fulfil|unified)\.js$|^\/bots(?:\/|$)|^\/node_modules(?:\/|$)|^\/package(?:-lock)?\.json$|^\/(?:liara|render)\.(?:json|ya?ml)$|\/\.|\.(?:md|map|env|lock|sql)$/i;
app.use((req, res, next) => {
  let p = req.path; try { p = decodeURIComponent(p); } catch (e) { return res.status(400).end(); }
  return BLOCKED.test(p) ? res.status(404).end() : next();
});
app.use(express.static(__dirname, { index: false, dotfiles: 'deny' }));

const PORT = process.env.PORT || 3000;
app.listen(PORT, () => console.log(`API روی پورت ${PORT} اجرا شد`));
