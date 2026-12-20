import { timingSafeEqual } from 'node:crypto';
import { getDailyStats } from '../lib/daily-stats.js';

function escapeHtml(str) {
  return String(str || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#039;');
}

function validKey(provided, expected) {
  if (!provided || !expected) return false;
  const a = Buffer.from(String(provided));
  const b = Buffer.from(String(expected));
  return a.length === b.length && timingSafeEqual(a, b);
}

function renderHtml({ date, timezone, configured, total, links, host }) {
  const rows = links.length
    ? links.map(item => `
        <div class="card">
          <div class="info">
            <div class="slug">/${escapeHtml(item.slug)}</div>
            ${item.title ? `<div class="title">${escapeHtml(item.title)}</div>` : ''}
            ${item.url ? `<div class="url">${escapeHtml(item.url)}</div>` : ''}
          </div>
          <div class="count">
            <strong>${item.clicks}</strong>
            <span>klik</span>
          </div>
        </div>`).join('')
    : '<div class="empty">Belum ada link terdaftar di STATIC_LINKS atau klik hari ini.</div>';

  return `<!DOCTYPE html>
<html lang="id">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width,initial-scale=1">
  <meta name="referrer" content="no-referrer">
  <title>Statistik Hari Ini — AutoShort</title>
  <style>
    :root { color-scheme: dark; }
    * { box-sizing: border-box; margin: 0; padding: 0; }
    body { font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif; background: #0b1020; color: #f1f5f9; min-height: 100vh; padding: 28px 16px; }
    .wrap { max-width: 640px; margin: 0 auto; }
    header { display: flex; justify-content: space-between; align-items: center; gap: 12px; margin-bottom: 20px; flex-wrap: wrap; }
    h1 { font-size: 1.35rem; font-weight: 700; }
    .sub { color: #94a3b8; font-size: 0.85rem; margin-top: 4px; }
    .btn { background: #5146cb; color: #fff; border: 0; border-radius: 10px; padding: 9px 14px; font-size: 0.85rem; font-weight: 600; cursor: pointer; text-decoration: none; }
    .btn:hover { background: #6358e1; }
    .banner { background: rgba(245, 158, 11, 0.14); border: 1px solid rgba(245, 158, 11, 0.4); color: #fde68a; border-radius: 12px; padding: 12px 14px; font-size: 0.84rem; margin-bottom: 16px; line-height: 1.5; }
    .summary { background: rgba(255,255,255,0.06); border: 1px solid rgba(255,255,255,0.12); border-radius: 16px; padding: 18px 20px; margin-bottom: 16px; display: flex; justify-content: space-between; align-items: center; }
    .summary span { color: #94a3b8; font-size: 0.88rem; }
    .summary strong { font-size: 2rem; color: #a5b4fc; }
    .list { display: flex; flex-direction: column; gap: 10px; }
    .card { background: rgba(255,255,255,0.05); border: 1px solid rgba(255,255,255,0.1); border-radius: 14px; padding: 14px 16px; display: flex; justify-content: space-between; align-items: center; gap: 14px; }
    .info { min-width: 0; }
    .slug { font-weight: 700; font-size: 0.96rem; color: #e2e8f0; word-break: break-all; }
    .title { font-size: 0.82rem; color: #cbd5e1; margin-top: 3px; }
    .url { font-size: 0.74rem; color: #64748b; margin-top: 3px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .count { text-align: right; flex-shrink: 0; }
    .count strong { display: block; font-size: 1.5rem; line-height: 1.1; color: #38bdf8; }
    .count span { font-size: 0.72rem; color: #94a3b8; }
    .empty { text-align: center; color: #94a3b8; padding: 32px 16px; background: rgba(255,255,255,0.04); border-radius: 14px; font-size: 0.9rem; }
    footer { text-align: center; color: #64748b; font-size: 0.75rem; margin-top: 22px; }
  </style>
</head>
<body>
  <div class="wrap">
    <header>
      <div>
        <h1>Statistik Hari Ini</h1>
        <div class="sub">${escapeHtml(date)} (${escapeHtml(timezone)}) &middot; ${escapeHtml(host)}</div>
      </div>
      <button class="btn" onclick="location.reload()">Segarkan</button>
    </header>
    ${configured ? '' : '<div class="banner">Upstash Redis belum terhubung. Tambahkan <code>UPSTASH_REDIS_REST_URL</code> dan <code>UPSTASH_REDIS_REST_TOKEN</code> (atau hubungkan Upstash Redis di Vercel Storage) lalu Redeploy agar klik mulai tercatat.</div>'}
    <div class="summary">
      <span>Total Klik Hari Ini</span>
      <strong>${total}</strong>
    </div>
    <div class="list">${rows}</div>
    <footer>Otomatis reset tiap jam 00:00 WIB &middot; 0 egress Supabase</footer>
  </div>
</body>
</html>`;
}

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('Referrer-Policy', 'no-referrer');
  if (req.method !== 'GET') return res.status(405).json({ error: 'Method not allowed' });

  const expectedKey = (process.env.STATS_KEY || process.env.ADMIN_TOKEN || '').trim();
  const wantsJson = req.query?.format === 'json' || (req.headers.accept || '').includes('application/json');

  if (!expectedKey) {
    return res.status(503).json({ error: 'Atur environment variable STATS_KEY di Vercel untuk membuka statistik hari ini.' });
  }

  const provided = req.headers?.authorization?.replace(/^Bearer\s+/i, '').trim() || req.query?.key || '';
  if (!validKey(provided, expectedKey)) {
    if (wantsJson) return res.status(401).json({ error: 'Kunci statistik tidak valid.' });
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    return res.status(401).send('<!DOCTYPE html><html lang="id"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Akses Ditolak</title><body style="font-family:sans-serif;background:#0b1020;color:#f1f5f9;text-align:center;padding:60px 20px"><h2>Kunci Statistik Diperlukan</h2><p style="color:#94a3b8;margin-top:8px">Buka halaman ini dengan parameter <code>?key=KUNCI_ANDA</code>.</p></body></html>');
  }

  try {
    const stats = await getDailyStats();
    if (wantsJson) return res.status(200).json(stats);
    const host = String(req.headers.host || '').split(':')[0];
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    return res.status(200).send(renderHtml({ ...stats, host }));
  } catch (error) {
    console.error('Daily stats error:', error.message);
    return res.status(502).json({ error: 'Gagal membaca statistik harian dari Redis.' });
  }
}
