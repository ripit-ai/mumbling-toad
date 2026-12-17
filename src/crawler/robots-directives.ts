/**
 * Robots directives (meta robots and X-Robots-Tag) that apply to this crawler.
 */

/** Directives that take a value after a colon, so `name: value` isn't a User-Agent prefix. */
const VALUE_DIRECTIVES = new Set(['max-snippet', 'max-image-preview', 'max-video-preview', 'unavailable_after']);

export interface RobotsDirectives {
  noindex: boolean;
  nofollow: boolean;
}

/**
 * The noindex/nofollow directives for the crawler whose robots.txt token is `token`.
 *
 * - `metaRobots`: the contents of the meta tags that apply to us (`robots` and `<token>`), comma-joined.
 * - `xRobotsTag`: the X-Robots-Tag values, comma-joined. A `<ua>:` prefix scopes it, and the directives
 *   after it, to that crawler until the next prefix; un-prefixed values apply to everyone.
 *
 * `none` means noindex and nofollow. Everything is case-insensitive.
 */
export function parseRobotsDirectives(metaRobots: string, xRobotsTag: string, token: string): RobotsDirectives {
  const out: RobotsDirectives = { noindex: false, nofollow: false };
  const ours = token.trim().toLowerCase();
  // Directives are comma-separated, but sites also use spaces and semicolons; accept all three.
  const apply = (text: string) => {
    for (const directive of text.split(/[\s,;]+/)) {
      if (directive === 'none') out.noindex = out.nofollow = true;
      else if (directive === 'noindex') out.noindex = true;
      else if (directive === 'nofollow') out.nofollow = true;
    }
  };

  apply(metaRobots.toLowerCase());

  // A joined header is ambiguous: after `<ua>: x`, a later un-prefixed directive could belong to that
  // crawler or to everyone. We read it as belonging to the last prefix (the conservative choice).
  let applies = true;
  for (const raw of xRobotsTag.split(',')) {
    let part = raw.trim().toLowerCase();
    // Only a leading `name:` can be a prefix. A date fragment such as `25 Jun 2026 15:00:00` (left
    // over from a comma inside an unavailable_after date) doesn't match, and `https://` is a URL.
    const prefix = /^([a-z0-9_-]+)\s*:(?!\/\/)\s*(.*)$/.exec(part);
    if (prefix) {
      const [, name, rest] = prefix as unknown as [string, string, string];
      if (VALUE_DIRECTIVES.has(name)) continue; // the rest is its value, not directives
      applies = name === ours;
      part = rest;
    }
    if (applies) apply(part);
  }
  return out;
}
