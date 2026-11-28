import type { Settings, State } from './model';
export function safeUrl(value: string): boolean {
  try { const u = new URL(value); return ['http:', 'https:'].includes(u.protocol) && !u.username && !u.password; } catch { return false; }
}
/**
 * Query/fragment keys that carry credentials. Keys are split into words (snake, kebab, camelCase), so
 * ordinary keys that merely contain a sensitive substring stay allowed: authuser, author, keyword,
 * zipcode, country_code. The old substring check blocked e.g. Google's ?authuser=0 everywhere.
 */
const SECRET_WORDS = new Set(['token', 'secret', 'password', 'passwd', 'pwd', 'credential', 'credentials', 'signature', 'sig', 'session', 'sessionid', 'sid', 'apikey', 'jwt', 'otp', 'saml', 'samlresponse', 'samlrequest', 'bearer', 'privatekey']);
const SECRET_KEYS = new Set(['code', 'auth', 'key', 'pass', 'ticket', 'nonce']);
const QUALIFIED = { code: ['auth', 'authorization', 'oauth', 'verification', 'otp', 'login', 'reset'], key: ['api', 'access', 'secret', 'private', 'auth', 'license'] } as const;
export function sensitiveParam(key: string): boolean {
  const lower = key.toLowerCase();
  if (SECRET_KEYS.has(lower)) return true;
  const words = key.replace(/([a-z0-9])([A-Z])/g, '$1 $2').toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);
  // PHPSESSID, JSESSIONID, ASPSESSIONID… are single upper-case words.
  if (words.some(w => SECRET_WORDS.has(w) || /sess(ion)?id$/.test(w))) return true;
  return (Object.keys(QUALIFIED) as (keyof typeof QUALIFIED)[]).some(word => words.includes(word) && words.some(w => (QUALIFIED[word] as readonly string[]).includes(w)));
}
/** Keys of the query and of the fragment, including SPA fragments such as #/page?code=… */
function paramKeys(u: URL): string[] {
  const hash = u.hash.slice(1);
  const hashQuery = hash.includes('?') ? hash.slice(hash.indexOf('?') + 1) : hash;
  return [...u.searchParams.keys(), ...new URLSearchParams(hashQuery).keys()];
}
export function storableUrl(value: string, settings: Pick<Settings, 'excludedHosts'>): boolean {
  if (!safeUrl(value) || value.length > 8192) return false;
  const u = new URL(value);
  if (settings.excludedHosts.some(h => u.hostname === h || u.hostname.endsWith(`.${h}`))) return false;
  if (/\/(?:oauth|authorize|callback|reset-password)(?:\/|$)/i.test(u.pathname)) return false;
  if (paramKeys(u).some(sensitiveParam)) return false;
  return true;
}
export function redact(s: State): void {
  for (const t of s.tabs) if (!storableUrl(t.url, s.settings)) { t.url = ''; t.title = '保存対象外のタブ'; }
  s.pins = s.pins.filter(p => storableUrl(p.url, s.settings));
  s.favorites = s.favorites.filter(f => storableUrl(f.url, s.settings));
  s.archive = s.archive.filter(a => storableUrl(a.url, s.settings));
}
