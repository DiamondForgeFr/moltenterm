# Browser backend authentication

FR-BRW-014 (#805) separates embedded browsing from application HTTP and WebSocket access. The raw legacy auth key
alone is insufficient. Electron generates a separate random proof secret for each backend startup, passes it only
to wavesrv's startup environment, and removes it from the backend environment after initialization. The main process
derives domain-separated HMAC-SHA256 proofs for `main` and `renderer`; the backend compares decoded proofs in constant time.
Neither the secret nor either proof is returned through the preload bridge.

| Caller | Transport and admission |
| --- | --- |
| App tab, hot spare, builder | Private in-memory app session. Exact registered WebContents, session, current main frame and expected document URL. Only non-navigation requests to the exact backend origin receive the renderer proof. |
| Electron main | Native HTTP and Node WebSocket attach the main proof, require an absent Origin, and disable redirects on privileged requests. HTTP applies this policy to both Electron net and global-fetch fallback. |
| Development renderer | Renderer proof plus the exact configured renderer Origin; authenticated media without Origin is accepted deliberately. CORS preflight allows only that configured Origin. |
| Packaged renderer | Renderer proof plus an absent Origin or exactly `molten-app://app`, the origin of the page the app scheme serves (#2847; `WAVETERM_APP_ORIGIN` carries it to the backend). `null` and `file://`, which the page had as a `file:` document, are refused once that origin is configured. CORS preflights and responses with the app origin require the injected renderer proof too. An origin alone, or an absent one, never grants access by itself. |
| Browser guest, popup, child frame, retired or navigated app contents | No app credential injection, even for the exact backend URL. Guest default and custom cookie partitions are preserved; the reserved app partition is rejected when attaching a webview. |
| CLI and remote peers | Existing Unix-domain/routed RPC identity and authorization remain in place. They do not use the browser HTTP/WS proof. |
| Public schema metadata | `/schema/` remains public. It supplies schemas, not window identity or privileged RPC. |
| Native PDF subframe | A random 256-bit resource token permits GET/HEAD (including Range) of one resolved PDF path and connection. It never authorizes service or WebSocket calls. |

PDF tokens expire after ten minutes, are bounded to 512 entries, and are pruned on issuance. Only the authenticated
renderer can mint, renew or revoke them. The mounted preview renews once per minute without reloading the PDF viewer,
revokes on disposal, and revokes a mint that finishes after disposal. Reads cannot extend a token's life. Requests
cannot substitute the path, connection, query or method; streaming rechecks PDF MIME before sending content. Responses
disable caching and referrer propagation. A leaked token grants only that resource until expiry or revocation; token
URLs must not be logged. Closing the backend revokes all tokens.

The app session listener strips copied app credential headers before deciding whether to inject replacements, including
on external redirects. Navigation requests are denied even when Electron still reports the previously trusted frame.
`get-auth-key` is restricted to the same registered main-frame identity. Broader IPC hardening is tracked separately in
#806; this change does not alter browser-agent consent or ownership checks.

Automated checks cover caller/origin matrices, real HTTP and WS handshakes using harmless metadata, exact frame/session
registration, navigation and destruction, native fallback transport, PDF Range/HEAD/expiry/revocation and preview lease
lifecycle. Human packaged verification remains required before 1.0.0: app startup, multiple windows/hot spares/builder,
PDF and media previews, default/custom guest login persistence, and guest/popup/subframe refusal against harmless app
metadata. Use a disposable isolated app profile for these checks, never the installed user profile.

## Content-Security-Policy of the app page (#1977)

The app renderer holds the privileged preload and the credentials above, so Electron main sets a Content-Security-Policy
on every response of the private app session for the app's own files (the packaged page, served by the app scheme, its
chunks and its workers, or the dev server): `emain/moltenterm-app-csp.ts`, installed by `getTrustedAppSession()`. The app
scheme's own handler (`emain/moltenterm-app-scheme.ts`) puts the same policy on every response it makes, so a response is
covered whether or not Electron runs the session's header hook on a custom scheme. It is a header and
not a `<meta>` tag because the backend endpoints are chosen at run time and a header also reaches the workers' own
scripts. It denies by default, runs only the app's own scripts (no inline script, no `eval`), allows no object, no
framing and no form submission, and connects only to the live backend endpoints (HTTP and WebSocket). Guests keep the
policy of the site they show: they run in other sessions.

Every source beyond `'self'` is listed with its reason in `AppCspAllowances`, and `moltenterm-app-csp.test.ts` fails when
the policy gains one that is not listed, or lists one it no longer has. Adding a source is a decision: name the code
that needs it. Each distinct violation is written once to the main log (`csp: blocked <directive>: <what>`). To find
what a change breaks without blocking it, start the app with `MOLTENTERM_CSP=report-only`; nothing in the product sets
it. Under the dev server (`task dev`) the policy only reports, since the hot reload client is not the app's own file; the
violations show in the terminal, and `MOLTENTERM_CSP=enforce` makes the dev server enforce. A packaged build always enforces.

## The app page's scheme (#2847)

The packaged page is served by `molten-app://app/` (`emain/moltenterm-app-scheme.ts`), not loaded from a file, so that
Chromium keeps a V8 code cache for it (a `codeCache` scheme must be `standard`). What it holds, in order of what matters:

- **It is handled on the private app session only.** `getTrustedAppSession()` installs the handler; no other session, no
  guest partition and not the default session has one, so a page of the browser panel that names an address of the
  scheme gets a network error. A `<webview>` whose first page is on the scheme does not attach either
  (`refusedWebviewSrc`), and the external-link rule drops such an address instead of asking.
- **An address without a scheme is never read against the app page.** A webview tag resolves a relative `src` against the
  page that holds it, which is on the scheme now. The browser panel and Wave's web view hand their webview an absolute
  address (`panelAddress`): a scheme-less one is a file, resolved against the root of the files as it was against the
  file the app page used to be, so it still loads, and still asks like any local page first (`local-page.ts`). Electron
  main refuses to attach a webview whose `src` has no scheme, whatever the tag was given, and reads the `src` as the URL
  parser does (a tab or a line break inside `molten-app` hides nothing).
- **It serves the built page and nothing else.** Only `GET` and `HEAD`, only a file under `<app>/frontend` (the folder the
  build writes), named by the scheme, the host `app` and a path: another host, a port or credentials in the address are
  refused. A path with an empty, `.` or `..` segment, a segment that starts with `.`, or one with a drive letter, a
  wildcard or a quote is refused, after one decoding: `%2e%2e`, `%2f`, `%5c` and a NUL cannot name a way out, and the
  joined path must stay under the folder. Everything refused is a 404 that says nothing about why. The scheme has no
  directory listing, no redirect and no write.
- **It brings no privilege the page did not have.** `standard`, `secure`, `supportFetchAPI`, `stream` and `codeCache`,
  each with its reason in `AppSchemePrivilegeReasons`; never `bypassCSP`, `corsEnabled`, `allowServiceWorkers` or
  `allowExtensions` (`moltenterm-app-scheme.test.ts` fails on them). The page's own origin is `molten-app://app`: the
  backend accepts it, with the renderer proof, and refuses `null` and `file://` from then on (`pkg/authkey`).
- **The policy, the preload and the registered frame are unchanged.** Every response carries the Content-Security-Policy
  of the previous section; the preload is the same file; the document address a registered frame must have
  (`getAppDocumentUrl()`) is `molten-app://app/index.html`, compared exactly.
- **Nothing V8 caches is written to disk.** The session is in memory (its partition has no `persist:`), and so is its
  code cache: the first view that loads the entry produces it (`v8CacheOptions: "bypassHeatCheck"`), the hot spare and
  each window opened after consume it, and it is gone when the app quits. No folder is named for it: Electron's
  `session.setCodeCachePath` is never called, and a test checks every file of `emain/`. A cache on disk would hold V8
  bytecode that V8 and Chromium check against the engine version, its flags and the script's text, none of which
  authenticates the bytecode itself, so whoever could write that folder might run code in the page's renderer in place of
  the signed script, which the asar integrity fuse does not cover. The price: a second launch compiles the entry again.
