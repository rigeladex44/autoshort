import { normalizeSlug, normalizeUrl } from './validation.js';

// Emergency redirects that do not touch the database (e.g. when Supabase is
// restricted). Configure STATIC_LINKS as JSON: {"slug":"https://destination"}.
// Slugs are case-sensitive, matching normal shortlinks.
let cachedRaw, cachedMap = new Map();
export function staticLinks() {
  const raw = process.env.STATIC_LINKS || '';
  if (raw === cachedRaw) return cachedMap;
  cachedRaw = raw;
  cachedMap = new Map();
  if (!raw.trim()) return cachedMap;
  let parsed;
  try { parsed = JSON.parse(raw); } catch { console.error('STATIC_LINKS is not valid JSON; ignored.'); return cachedMap; }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) { console.error('STATIC_LINKS must be a JSON object; ignored.'); return cachedMap; }
  for (const [slug, destination] of Object.entries(parsed)) {
    try { cachedMap.set(normalizeSlug(slug), normalizeUrl(destination)); }
    catch { console.error('STATIC_LINKS entry ignored:', slug); }
  }
  return cachedMap;
}
export function staticDestination(slug) { return staticLinks().get(slug) || null; }
