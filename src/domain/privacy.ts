import type { Settings, State } from './model';
export function safeUrl(value: string): boolean {
  try { const u = new URL(value); return ['http:', 'https:'].includes(u.protocol) && !u.username && !u.password; } catch { return false; }
}
export function storableUrl(value: string, settings: Pick<Settings, 'excludedHosts'>): boolean {
  if (!safeUrl(value) || value.length > 8192) return false;
  const u = new URL(value);
  if (settings.excludedHosts.some(h => u.hostname === h || u.hostname.endsWith(`.${h}`))) return false;
  if (/\/(?:oauth|authorize|callback|reset-password)(?:\/|$)/i.test(u.pathname)) return false;
  if ([...u.searchParams.keys(), ...new URLSearchParams(u.hash.slice(1)).keys()].some(k => /token|secret|password|code|auth|session|key|credential|signature/i.test(k))) return false;
  return true;
}
export function redact(s: State): void {
  for (const t of s.tabs) if (!storableUrl(t.url, s.settings)) { t.url = ''; t.title = '保存対象外のタブ'; }
  s.pins = s.pins.filter(p => storableUrl(p.url, s.settings));
  s.favorites = s.favorites.filter(f => storableUrl(f.url, s.settings));
  s.archive = s.archive.filter(a => storableUrl(a.url, s.settings));
}
