/**
 * Instagram exports write UTF-8 bytes as \u00XX escapes, so after JSON.parse
 * "é" shows up as "Ã©". Re-interpreting the code units as bytes fixes it.
 * Strings with chars above U+00FF are already proper Unicode and left untouched.
 */
export function fixMojibake(value) {
  if (typeof value !== 'string' || !value) return value ?? '';
  if (/[^\u0000-\u00ff]/.test(value)) return value;
  const decoded = Buffer.from(value, 'latin1').toString('utf8');
  return decoded.includes('\uFFFD') ? value : decoded;
}

/** Lowercase, accent-insensitive form used for search and tag matching. */
export function fold(value) {
  return value.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();
}
