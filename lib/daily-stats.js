import { staticLinks } from './static-links.js';

// Lightweight daily-only click counter backed by Upstash Redis REST API.
// Supports both UPSTASH_REDIS_REST_* and Vercel Storage KV_REST_API_* env vars.
export function redisConfig() {
  const url = (process.env.UPSTASH_REDIS_REST_URL || process.env.KV_REST_API_URL || '').trim().replace(/\/$/, '');
  const token = (process.env.UPSTASH_REDIS_REST_TOKEN || process.env.KV_REST_API_TOKEN || '').trim();
  return url && token ? { url, token } : null;
}

export function todayWib(now = new Date()) {
  const wib = new Date(now.getTime() + 7 * 60 * 60 * 1000);
  return wib.toISOString().slice(0, 10);
}

export function dailyKey(dateStr) {
  return `autoshort:clicks:${dateStr}`;
}

async function redisPipeline(commands, timeoutMs = 2500) {
  const cfg = redisConfig();
  if (!cfg) return null;
  const response = await fetch(`${cfg.url}/pipeline`, {
    method: 'POST',
    signal: AbortSignal.timeout(timeoutMs),
    headers: {
      Authorization: `Bearer ${cfg.token}`,
      'Content-Type': 'application/json'
    },
    body: JSON.stringify(commands)
  });
  if (!response.ok) throw new Error(`Redis error (${response.status})`);
  return response.json();
}

export async function recordDailyClick(slug, now = new Date()) {
  if (!redisConfig() || !slug) return false;
  const key = dailyKey(todayWib(now));
  // Increment slug count and auto-expire key after 48 hours so storage stays tiny.
  await redisPipeline([
    ['HINCRBY', key, slug, 1],
    ['EXPIRE', key, 172800]
  ], 2000);
  return true;
}

export async function getDailyStats(now = new Date()) {
  const date = todayWib(now);
  const cfg = redisConfig();
  const pinned = staticLinks();
  const counts = new Map();

  if (cfg) {
    const key = dailyKey(date);
    const data = await redisPipeline([['HGETALL', key]], 5000);
    const raw = data?.[0]?.result;
    if (Array.isArray(raw)) {
      for (let i = 0; i + 1 < raw.length; i += 2) {
        counts.set(String(raw[i]), Number(raw[i + 1]) || 0);
      }
    } else if (raw && typeof raw === 'object') {
      for (const [slug, val] of Object.entries(raw)) {
        counts.set(slug, Number(val) || 0);
      }
    }
  }

  const allSlugs = new Set([...pinned.keys(), ...counts.keys()]);
  const links = [...allSlugs].map(slug => {
    const meta = pinned.get(slug);
    return {
      slug,
      clicks: counts.get(slug) || 0,
      title: meta?.og_title || '',
      url: meta?.destination_url || ''
    };
  }).sort((a, b) => b.clicks - a.clicks || a.slug.localeCompare(b.slug));

  const total = links.reduce((sum, item) => sum + item.clicks, 0);
  return { date, timezone: 'WIB', configured: Boolean(cfg), total, links };
}
