/**
 * URL normalization and validation utilities
 */

export function normalizeUrl(input: string): string {
  let url = input.trim();

  // Auto-prepend https:// if no protocol
  if (!url.match(/^https?:\/\//i)) {
    url = "https://" + url;
  }

  try {
    const parsed = new URL(url);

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

export function validateUrl(input: string): { valid: boolean; error?: string } {
  try {
    normalizeUrl(input);
    return { valid: true };
  } catch {
    return { valid: false, error: "Please enter a valid domain or URL" };
  }
}
