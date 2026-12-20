# Crawling sites that need credentials (design)

Roadmap item F37. Status: approved 2026-12-20.

## Intent

Crawl sites that turn away anonymous visitors, mainly staging sites before launch. Two cases were asked for by name:
Cloudflare Access service tokens, and mTLS (client certificates). There is no real site to test against yet.

## Today

- A protected page is recorded as a 401 or 403 row. URLs containing `user:pass@` are refused.
- Pages, images and robots.txt go through `ManualRedirectHttpClient`. Sitemaps use `fetchCapped`, and the sitemap
  given to `--list` is fetched with its own client. With JavaScript rendering on, Chromium fetches a page's assets
  and API calls itself, in a context that shares no cookies with the HTTP client.
- Crawl options are stored in the database as plain text, and copied into JSON exports and saved config files.
- The HTTP client library, impit, can't present a client certificate.

## Decided with the user

- Settings may hold references to secrets, and a separate credentials file is supported as well.
- Someone who writes a secret directly in settings is warned and shown the better options, not stopped.
- Cloudflare Access service tokens and mTLS are supported.

The rest was proposed by Claude and approved with the design.

## Goals

### Kinds of credentials
- **Headers**, sent on every request. They cover service tokens (`CF-Access-Client-Id`, `CF-Access-Client-Secret`,
  which Cloudflare says to send with every request), bearer tokens and cookies.
- **Basic auth**: username and password.
- **A client certificate**: PEM certificate and key, or PFX, with an optional passphrase.

They can be combined.

### One format, two places
```json
{
  "hosts": ["api.staging.example.com"],
  "headers": { "CF-Access-Client-Id": "${CF_ID}", "CF-Access-Client-Secret": "${CF_SECRET}" },
  "basicAuth": { "username": "audit", "password": "${STAGING_PASSWORD}" },
  "clientCertificate": { "cert": "client.pem", "key": "client.key", "passphrase": "${KEY_PASSPHRASE}" }
}
```
Every key is optional. A PFX certificate is `{ "pfx": "client.p12", "passphrase": "…" }`.

1. **In settings:** a new crawl option `auth` in a `--config` file, holding either the object above or
   `{ "file": "staging-auth.json" }`.
2. **A credentials file:** `--auth <file.json>`, in the interface and headless, with the object above. It is the same
   as setting `auth` to `{ "file": … }`, and replaces any `auth` from the config file. It also works with `--resume`
   and `--restart` in both modes, where it replaces the session's stored `auth`. It is refused with `--open`,
   `--sessions` and `--delete-session`.

- `${NAME}` is replaced by an environment variable when the crawl starts, in any header, username, password or
  passphrase, alone or inside text (`Bearer ${TOKEN}`). An unset or empty variable stops the crawl and is named.
- **In settings**, use references. A value written directly works too, with a warning when it looks secret: a
  password, a passphrase, or a header whose name contains `auth`, `cookie`, `token`, `secret`, `key`, `password`,
  `session` or `bypass`. The warning names the field, never the value, says that it will be stored in the crawl
  database, and suggests `${NAME}` or `--auth <file>`. It never stops the crawl.
- **In a credentials file**, values may be written directly. If other users can read the file, the crawl warns but
  goes on (not checked on Windows).
- Paths are relative to the file that contains them, or to the current folder for `--auth`. They are stored as
  absolute paths.
- Header names and values are checked when loaded. `Host`, `User-Agent`, `Content-Length`, `Connection` and
  `Transfer-Encoding` are refused. So is `Authorization` together with `basicAuth`. At most 20 headers.

### Sessions
- A session stores `auth` as written: references and paths, plus any value the person wrote directly in settings.
  Files and variables are read again at every start, so a resume picks up a rotated secret and stops with a clear
  message if a file or variable is missing.
- Viewing and exporting a session never read credentials.
- Secrets that come from a variable or a credentials file are never written to the database, exports or saved config
  files. No secret, whatever its source, appears in logs, error messages or on the screen.
- A value written directly in settings is kept in the database and in config files saved with `s`, so that they keep
  working. JSON exports replace it with `(hidden)`, since exports are made to be shared.

### Where credentials are sent
- To the start URL's host and its `www` twin, and to `hosts`. Nothing else, even when Domain scope crawls other
  subdomains. No wildcards.
- **Start URL:** the same scheme and port as the start URL. If it is `http://` on the default port, also `https://`
  on the default port, since such sites usually redirect. Other ports on the host need a `hosts` entry.
- **A `hosts` entry** is an exact host with an optional port: `api.example.com` means `https://` on port 443. Plain
  HTTP must be asked for: `http://staging.local:8080`. So credentials are never sent unencrypted unless the start
  URL or a `hosts` entry says `http://`.
- **List mode has no single site, so only `hosts` counts**, including for the sitemap given to `--list`. A list crawl
  with credentials but no `hosts` is refused.
- The rules apply to each request and each redirect hop, in the HTTP client, in sitemap and robots.txt fetches, and
  in Chromium. Playwright carries added headers over to redirects, so a redirect to another host must be handled
  there explicitly.
- At the start, the crawl logs which credentials go where, with variable names but not values:
  `Credentials for staging.example.com: CF-Access-Client-Secret (from CF_SECRET)`. A config file from someone else
  could name any variable, and this makes that visible.

### One site at a time in the interface
The interface carries settings from one crawl to the next, so credentials must not follow along to another site.
- Credentials from `--auth` or `--config` belong to the first site crawled in that run. Credentials from a stored
  session belong to that session's start host.
- When the next crawl from the prompt starts on another host (a `www` twin counts as the same), it runs without
  `auth`, and a line says so. A list crawl keeps them only if they name `hosts`.
- `--auth` applies to the crawl given on the command line, or to the first new crawl from the prompt. Another session
  resumed from the sessions screen uses its own stored `auth`.

### Personal defaults
`auth` is never part of them: it would follow the person to every site. `d` in Options leaves it out, and a personal
settings file containing it is refused.

### When access is refused
With credentials set, one request to the start URL is made before the crawl (in list mode, to the first listed URL
on a credentialed host). Redirects that stay on credentialed hosts are followed. The crawl stops with a message, and nothing is
recorded, when the answer is:
- 401 or 403;
- a redirect to a `cloudflareaccess.com` login page (the message says to check the token and that the policy
  action is Service Auth);
- a TLS failure while using a client certificate.

Headless exits with its usage and start-up error code. Resume makes the same check and leaves the session as it was.
Later 401 and 403 responses are ordinary rows, as today.

### In Options
A line on the Requests section shows `Credentials: staging-auth.json` or `Credentials: 2 headers, client
certificate`, or `None`. It is read-only. Credentials are set in a file, with `--auth` or `--config`. `s` saves `auth` with
the rest. Text from files is cleaned for the terminal.

## Non-goals

- Form login, digest auth and proxies.
- Typing credentials into Options.
- Different credentials for different hosts in one crawl.
- Reading the operating system's certificate store or keychain.
- Detecting links that log out or delete things. The README warns about crawling while logged in and shows how to
  exclude such URLs.

## Anti-goals

- A secret reaching a host it wasn't meant for, or being written somewhere its owner didn't put it.
- A site's JavaScript API calls failing because the browser lacks credentials the HTTP client has.

## Approaches

1. **Settings hold references, and can point to a credentials file (chosen: the user wants both).** One format, so
   there is one parser and one set of rules. Sessions and config files that use references stay safe to share.
2. References only: safest, but needs environment variables even for a quick one-off.
3. A credentials file only: simple, but separate from the config file that describes the rest of the crawl.
4. Typed into Options and kept in memory: lost on resume and useless headless. Not chosen.

**mTLS:** a crawl with a client certificate uses a client built on Node's `https`, and all others keep impit. The
new client speaks HTTP/1.1 and doesn't imitate Chrome's connection fingerprint, so bot protection may treat it
differently. Switching every crawl to it was rejected because it would change how existing crawls look to servers.
It must match impit's behaviour where the crawler depends on it: compressed bodies decoded, broken server
certificates accepted, redirects returned rather than followed, cookies kept, cancellation honoured. Chromium takes
the certificate through Playwright's `clientCertificates`, per origin.

## Left to the builder

- How headers are added in Chromium without following a redirect off the host. Page cookies can't be set by
  overriding headers, so `Cookie` needs the browser context's cookie API.
- How cookies set by the server are handled in Chromium. Today they aren't shared. Keep that unless it breaks a case above.
- Module layout, and how the check before the crawl fits the interface's start-up.

## Testing

- Local servers: one that requires Cloudflare's two headers and otherwise redirects to a fake login host, or
  answers 403; one with basic auth; one that requires a client certificate signed by a test CA.
- Each kind of credential with and without JavaScript rendering, including a page that calls an API on the same host.
- A second host that records what it receives: no credentials from links, images, scripts, or redirects in either client.
- A known secret from a variable and from a credentials file, searched for in the database, every export, the saved
  config, the debug log and the output. One written directly in settings: the warning appears, the crawl runs, and
  the secret is absent from exports, logs and output.
- Resume with a changed, missing and rotated secret.
- Real Cloudflare Access stays untested until a site is available. The README and final report say so.
