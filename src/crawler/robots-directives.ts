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
  const apply = (directive: string) => {
    if (directive === 'none') out.noindex = out.nofollow = true;
    else if (directive === 'noindex') out.noindex = true;
    else if (directive === 'nofollow') out.nofollow = true;
  };

  for (const part of metaRobots.split(',')) apply(part.trim().toLowerCase());

  let applies = true;
  for (const raw of xRobotsTag.split(',')) {
    let part = raw.trim().toLowerCase();
    const colon = part.indexOf(':');
    if (colon > 0) {
      const name = part.slice(0, colon).trim();
      if (!VALUE_DIRECTIVES.has(name)) {
        applies = name === ours;
        part = part.slice(colon + 1).trim();
      }
    }
    if (applies) apply(part);
  }
  return out;
}
