import { normalizeSlug, normalizeUrl } from './validation.js';

// Emergency redirects that do not touch the database (e.g. when Supabase is
// restricted). Configure STATIC_LINKS as JSON:
//   {"slug":"https://destination"}
// or with optional social preview metadata:
//   {"slug":{"url":"https://destination","title":"Judul","description":"...","image":"https://..."}}
// Slugs are case-sensitive, matching normal shortlinks.
let cachedRaw, cachedMap = new Map();
function parseEntry(value) {
  if (typeof value === 'string') {
    return { destination_url: normalizeUrl(value), og_title: '', og_description: '', og_image: '' };
  }
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Invalid entry');
  const destination_url = normalizeUrl(value.url || value.destination_url);
  const og_title = String(value.title || value.og_title || '').trim().slice(0, 200);
  const og_description = String(value.description || value.og_description || '').trim().slice(0, 1000);
  const rawImage = String(value.image || value.og_image || '').trim();
  const og_image = rawImage
    ? (rawImage.startsWith('/') && !rawImage.startsWith('//') ? rawImage : normalizeUrl(rawImage))
    : '';
  return { destination_url, og_title, og_description, og_image };
}
export function staticLinks() {
  const raw = process.env.STATIC_LINKS || '';
  if (raw === cachedRaw) return cachedMap;
  cachedRaw = raw;
  cachedMap = new Map();
  if (!raw.trim()) return cachedMap;
  let parsed;
  try { parsed = JSON.parse(raw); } catch { console.error('STATIC_LINKS is not valid JSON; ignored.'); return cachedMap; }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) { console.error('STATIC_LINKS must be a JSON object; ignored.'); return cachedMap; }
  for (const [slug, value] of Object.entries(parsed)) {
    try { cachedMap.set(normalizeSlug(slug), parseEntry(value)); }
    catch { console.error('STATIC_LINKS entry ignored:', slug); }
  }
  return cachedMap;
}
export function staticLink(slug) { return staticLinks().get(slug) || null; }
export function staticDestination(slug) { return staticLink(slug)?.destination_url || null; }
