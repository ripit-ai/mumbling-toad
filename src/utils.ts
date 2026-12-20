/**
 * URL normalization and validation utilities
 */

export const CREDENTIALS_ERROR = "Credentials in URLs are not supported: use --auth <file>";

export function normalizeUrl(input: string): string {
  let url = input.trim();

  // Auto-prepend https:// if no protocol
  if (!url.match(/^https?:\/\//i)) {
    url = "https://" + url;
  }

  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    throw new Error("Invalid URL format");
  }
  // Credentials must not end up stored in the crawl database: --auth and config files keep them apart.
  if (parsed.username || parsed.password) {
    throw new Error(CREDENTIALS_ERROR);
  }

  try {
    // Validate that protocol is http or https
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
      throw new Error("Invalid protocol");
    }

    // Validate that hostname exists and is valid
    if (!parsed.hostname || !parsed.hostname.match(/^[a-zA-Z0-9.-]+$/)) {
      throw new Error("Invalid hostname");
    }

    // Strip trailing slash from pathname (but keep root /)
    if (parsed.pathname.endsWith("/") && parsed.pathname.length > 1) {
      parsed.pathname = parsed.pathname.slice(0, -1);
    }
    return parsed.href;
  } catch {
    throw new Error("Invalid URL format");
  }
}

/**
 * Canonical identity for a URL, used as a key in the crawl queue and urls table.
 * Unlike normalizeUrl (prompt input), this keeps trailing slashes, query order and
 * utm_* params distinct; it only lowercases scheme/host, drops default ports and fragments.
 * Throws on an invalid URL.
 */
export function canonicalizeUrl(url: string, base?: string): string {
  const parsed = new URL(url, base);
  parsed.hash = '';
  return parsed.href;
}

/**
 * A redirect or meta refresh target as a canonical URL: resolved against `base`, http(s) only, with any
 * username/password removed (never stored, shown, exported or requested). null when unusable.
 */
export function resolveHttpUrl(raw: string, base: string): string | null {
  let parsed: URL;
  try {
    parsed = new URL(raw, base);
  } catch {
    return null;
  }
  if ((parsed.protocol !== 'http:' && parsed.protocol !== 'https:') || !parsed.hostname) return null;
  parsed.username = '';
  parsed.password = '';
  return canonicalizeUrl(parsed.href);
}

export function validateUrl(input: string): { valid: boolean; error?: string } {
  try {
    normalizeUrl(input);
    return { valid: true };
  } catch (err) {
    if (err instanceof Error && err.message === CREDENTIALS_ERROR) {
      return { valid: false, error: CREDENTIALS_ERROR };
    }
    return { valid: false, error: "Please enter a valid domain or URL" };
  }
}

/**
 * Make a string safe to print to a terminal: replaces C0, DEL and C1 control characters with U+FFFD,
 * so values read from a (possibly crafted) database can't carry ANSI/OSC escape sequences.
 */
export function sanitizeForTerminal(s: string): string {
  // eslint-disable-next-line no-control-regex
  return s.replace(/[\u0000-\u001f\u007f-\u009f]/g, '�');
}

/** A size in bytes, in B under 1 KB, else KB (one decimal under 10), else MB; '' when unknown. */
export function formatSize(bytes: number | null): string {
  if (bytes === null) return '';
  if (bytes < 1024) return `${bytes} B`;
  const kb = bytes / 1024;
  if (kb < 1024) return kb < 10 ? `${kb.toFixed(1)} KB` : `${Math.round(kb)} KB`;
  const mb = kb / 1024;
  return mb < 10 ? `${mb.toFixed(1)} MB` : `${Math.round(mb)} MB`;
}
