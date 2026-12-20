// Vercel Serverless Function: Redirect Engine with Social Media Preview Support
// (WhatsApp, Telegram, Facebook, Twitter/X, Discord Open Graph cards)

function isSocialBot(userAgent) {
  const ua = (userAgent || '').toLowerCase();
  return (
    ua.includes('whatsapp') ||
    ua.includes('facebookexternalhit') ||
    ua.includes('facebot') ||
    ua.includes('telegrambot') ||
    ua.includes('twitterbot') ||
    ua.includes('linkedinbot') ||
    ua.includes('discordbot') ||
    ua.includes('slackbot') ||
    ua.includes('pinterest') ||
    ua.includes('googlebot')
  );
}

function escapeHtml(str) {
  if (!str) return '';
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#039;');
}

import { configured, findLink, recordClick, fail, verifyPassword } from '../lib/db.js';
import { normalizeSlug, normalizeUrl, linkState } from '../lib/validation.js';
import { staticLink } from '../lib/static-links.js';
import { recordDailyClick } from '../lib/daily-stats.js';
function renderPreviewHtml({ shortUrl, destination, title, description, imageUrl }) {
  return `<!DOCTYPE html>
<html lang="id">
<head>
  <meta charset="utf-8">
  <title>${escapeHtml(title)}</title>
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  
  <!-- Open Graph / WhatsApp / Facebook Preview -->
  <meta property="og:type" content="website">
  <meta property="og:url" content="${escapeHtml(shortUrl)}">
  <meta property="og:title" content="${escapeHtml(title)}">
  <meta property="og:description" content="${escapeHtml(description)}">
  ${imageUrl ? `<meta property="og:image" content="${escapeHtml(imageUrl)}">` : ''}

  <!-- Twitter Preview -->
  <meta name="twitter:card" content="${imageUrl ? 'summary_large_image' : 'summary'}">
  <meta name="twitter:title" content="${escapeHtml(title)}">
  <meta name="twitter:description" content="${escapeHtml(description)}">
  ${imageUrl ? `<meta name="twitter:image" content="${escapeHtml(imageUrl)}">` : ''}

  <!-- Automatic Redirect -->
  <meta http-equiv="refresh" content="0; url=${escapeHtml(destination)}">
</head>
<body style="font-family:sans-serif; background:#090d16; color:#fff; text-align:center; padding:50px 20px;">
  <p>Mengalihkan Anda ke <a href="${escapeHtml(destination)}" style="color:#38bdf8;">${escapeHtml(destination)}</a>...</p>

</body>
</html>`;
}
export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store');
  if (!['GET', 'POST', 'HEAD'].includes(req.method)) return res.status(405).end();
  try {
    let cleanSlug;
    try { cleanSlug = normalizeSlug(req.query.slug); } catch { return res.status(400).send('Slug tidak valid.'); }
    const fallback = (flag = '') => { res.writeHead(302, { Location: `/redirect.html?slug=${encodeURIComponent(cleanSlug)}${req.query.src === 'qr' ? '&src=qr' : ''}${flag}` }); return res.end(); };
    // Emergency static links are served without any database request.
    const pinned = staticLink(cleanSlug);
    if (pinned) {
      if (req.method === 'POST') return res.status(200).json({ destination_url: pinned.destination_url });
      const userAgent = req.headers['user-agent'] || '';
      if (isSocialBot(userAgent) && (pinned.og_title || pinned.og_description || pinned.og_image)) {
        const host = String(req.headers['host'] || '').replace(/^https?:\/\//, '').replace(/\/$/, '');
        const imageUrl = pinned.og_image.startsWith('/') ? `https://${host}${pinned.og_image}` : pinned.og_image;
        res.setHeader('Content-Type', 'text/html; charset=utf-8');
        return res.status(200).send(renderPreviewHtml({
          shortUrl: `https://${host}/${cleanSlug}`,
          destination: pinned.destination_url,
          title: pinned.og_title || cleanSlug,
          description: pinned.og_description,
          imageUrl
        }));
      }
      if (!isSocialBot(userAgent) && req.method !== 'HEAD') {
        try { await recordDailyClick(cleanSlug); } catch (error) { console.error('Daily click tracking failed:', error.message); }
      }
      res.writeHead(307, { Location: pinned.destination_url });
      return res.end();
    }
    if (!configured()) return fallback();
    let link;
    try { link = await findLink(cleanSlug,req.headers.host); }
    catch (error) {
      console.error('Link lookup failed for slug', cleanSlug, error.message);
      res.setHeader('Content-Type', 'text/html; charset=utf-8');
      return res.status(503).send('<!DOCTYPE html><html lang="id"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Tautan sementara tidak tersedia</title><body style="font-family:sans-serif;text-align:center;padding:60px 20px"><h1>Tautan sementara tidak tersedia</h1><p>Layanan sedang mengalami gangguan. Silakan coba lagi nanti.</p></body></html>');
    }
    if (!link) return fallback('&missing=true');
    const state = linkState(link);
    if (state === 'paused' || state === 'expired') return fallback(`&${state}=true`);
    if (state === 'protected' && req.method !== 'POST') return fallback('&protected=true');
    if (state === 'protected' && !verifyPassword(req.body?.password, link.password)) return res.status(403).json({ error: 'Kata sandi salah.' });
    const userAgent = req.headers['user-agent'] || '';
    const destination = normalizeUrl(link.destination_url);
    link.destination_url = destination;
    if (!isSocialBot(userAgent) && req.method !== 'HEAD') {
      try { await recordClick(req, link); } catch { console.error('Click tracking failed for link', link.id); }
    }
    if (req.method === 'POST') return res.status(200).json({ destination_url: destination });
      // Check if social preview metadata exists
      const previewTitle = link.og_title || link.title || cleanSlug;
      const previewDesc = link.og_description || '';
      const host = (req.headers['host']).replace(/^https?:\/\//, '').replace(/\/$/, '');
      const shortUrl = `https://${host}/${cleanSlug}`;

      let previewImageUrl = link.og_image || '';
      if (previewImageUrl.startsWith('data:image/')) {
        previewImageUrl = `https://${host}/api/image?slug=${encodeURIComponent(cleanSlug)}`;
      }

      // If social bot (WhatsApp, Telegram, Facebook, etc.), return HTML with OpenGraph tags
      if (isSocialBot(userAgent)) {
        res.setHeader('Content-Type', 'text/html; charset=utf-8');
        return res.status(200).send(renderPreviewHtml({
          shortUrl,
          destination: link.destination_url,
          title: previewTitle,
          description: previewDesc,
          imageUrl: previewImageUrl
        }));
      }


    res.writeHead(307, { Location: destination });
    return res.end();
  } catch (error) { return fail(res, error); }
}
