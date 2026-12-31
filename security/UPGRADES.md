# Dependency upgrades for #810

KaTeX 0.18.10 is pinned by an exact npm override for Mermaid, Streamdown, rehype-katex and
micromark-extension-math (#1602). Their current 0.16 dependency ranges do not include it; the override is a
qualified compatibility exception, not an upstream-supported range. Reassess and remove it when all consumers
support a patched version, and repeat renderer, trust and resource-limit tests on consumer upgrades. Registry
0.18.11 is deprecated by its publisher for accidentally introduced breaking changes; 0.18.10 is not deprecated.
Its Commander 15 CLI dependency requires Node >=22.12.0; the renderer does not use that CLI. CI uses Node 22.
Existing Streamdown sanitization strips KaTeX formatting and MathML, including before this change (#1610).

Electron is pinned to 45.8.2 (#2975; 45.6.1 from #2797, 45.3.4 from #2357, 45.2.3 from #1983, 45.2.0 from #1590),
with the developer-approved macOS 13+ minimum. Electron 42 is out of support; the earlier #810 choice of 42.11.15 and
macOS 12 support is historical. Historic performance baselines keep their recorded versions. Electron 45 is tentatively
supported until April 27, 2027; the pinned lifecycle review expires at the start of March 18, 2027 UTC. It was renewed
on December 18, 2026 (#2975, the release notes reviewed; the packaged build is requalified by the developer before it
ships):
45.8.2 (December 18) is the newest 45.x, with no Electron advisory holding it, 45 is among the three supported stable
majors (43 to 45) and the schedule still gives April 27, 2027 for 45 and January 5, 2027 for 46 stable. The 45.2.1 to
45.2.3 notes carry Chromium 156.0.8078.75 to .80 and upstream Chromium, ANGLE, Dawn, FFmpeg, PDFium, Skia and V8
backports, Node.js 24.22.2, and two fixes (a Wayland crash with a hidden parent window, `removeInsertedCSS()` and
user-origin stylesheets); no API changes. The 45.3.0 to 45.3.4 notes carry Chromium 156.0.8078.96 then .100, 48
upstream ANGLE, Chromium, Dawn, Skia and V8 backports (use-after-frees, JIT and GPU fixes, the file system access
blocklist), Node.js 24.22.3 (a security release: HTTP/2 and TLS fixes rated high), the distrust of eMudhra's revoked
RSA intermediates, and fixes MoltenTerm meets: a main-process crash when a permission callback answers after its
`<webview>` is gone, a crash when DevTools Fetch interception resumes a response, cookies set just before quitting
now saved, canvas `font` with leading whitespace accepted (what #2065 works around), and a leak of right-clicked
elements. The only addition is `chrome.storage.managed` for extensions, which MoltenTerm does not load; no API is
removed or changed. The 45.4.1 to 45.6.1 notes carry Chromium 156.0.8078.109 (45.5.0), .114 (45.6.0) then .129
(45.6.1), backports from upstream ANGLE, Chromium, Dawn, dxc, FFmpeg, leveldb, PDFium, Skia, V8 and zstd, and Node.js
24.23.0 (45.6.0, a feature release of the 24 line, not a security release). The only addition is
`prefersAnimatedImagesStartPaused` in `systemPreferences.getAnimationSettings()`, which MoltenTerm does not call; no
API is removed or changed, and no note touches the fuses, the sandbox or a permission API. The fixes MoltenTerm can
meet: `<webview>`, DevTools and dialogs following a moved `WebContentsView` to its new window, Node.js timers of a
renderer that stopped after a page reload (45.6.0), renderer crashes in `webFrame.setSpellCheckProvider` and
`AudioParam.cancelAndHoldAtTime()`, and the `prefers-contrast` media query now following the system's contrast
setting (45.5.0). The 45.6.2 to 45.8.2 notes carry Chromium 156.0.8078.149 (45.8.0), .157 (45.8.1) then .159
(45.8.2), backports from upstream ANGLE, Chromium, Dawn, icu, PDFium, Skia, V8 and WebRTC, and Node.js 24.24.0 (45.8.0),
a security release: four advisories rated high (http2, TLS and crypto), eleven medium (http, http2, TLS and net) and
one low (the permission model). No API is added, removed or changed, and no note touches the fuses, the sandbox or a
permission API. The one fix MoltenTerm meets everywhere is the slow loading of scripts from the V8 code cache
(45.6.2). The other two are platform-specific and do not reach `emain/`: console child processes of a detached launch
that ignored Ctrl+C on Windows (45.6.2; the one detached spawn is the update swap script of `moltenterm-update.ts`, a
shell script with no console to signal) and missing crash reports from `child_process.fork()` on Linux (45.8.0;
`emain/` forks nothing and starts no crash reporter). The patch deadlines,
the daily and release-time staleness check and the bump procedure are in [ELECTRON.md](ELECTRON.md); a bump is
requalified on a packaged build before it ships.
See [Electron releases](https://releases.electronjs.org/), its
[support policy](https://www.electronjs.org/docs/latest/tutorial/electron-timelines) and
[macOS 12 removal in Electron 44](https://www.electronjs.org/docs/latest/breaking-changes#removed-macos-12-support).

The application updates shell-quote, ws, electron-updater, colord, uuid and Mermaid within their existing major
APIs, plus compatible vulnerable transitives. Vite remains on its patched 6.4 line. React and ReactDOM are pinned
together at 19.2.9 in both application workspaces; independent caret resolution can produce incompatible peers.

Vitest 4.1.12 fixes the UI-server and mocker advisories. The existing test API stays in place. Its
[migration guide](https://v4.vitest.dev/guide/migration.html) explains the two narrow test adaptations: callable
mock signatures are explicit, and reusing an existing console spy requires clearing setup calls before observing
the action under test. Production window/agent behavior is unchanged.

Papa Parse moves to 5.7.1 (#3058: GHSA-2m3w-6mh6-8j3w, quadratic scan of a quoted CSV without a delimiter). Its one
caller is the CSV preview (`frontend/app/view/preview/csvview.tsx`), which parses files of up to 10 MB in the renderer.
parse5 moves to 8.1.1 where the application ships it (#3058: GHSA-wp8c-jm64-5g84, a `RangeError` on two low
surrogates) by a lock update of its two parents within their ranges, without an override: hast-util-raw 9.2.2 (raw HTML
in Markdown, through rehype-raw) and hast-util-from-html 2.1.0 (through Streamdown's rehype-katex). parse5 8 is
ESM-only, as its two parents are. `scripts/security/parser-runtime.test.ts` checks both advisories' inputs. The docs
workspace keeps parse5 7.3.0, reviewed in `TRIAGE.md` with plist 3.1.0.

es-toolkit moves from 1.45.1 to 1.54.0 (#3065: GHSA-mc5p-3gj7-h877, code injection through the options of
`compat/template`, fixed in 1.53.1) by a lock update within the ranges of Mermaid (`^1.45.1`) and the Tsunami
frontend's recharts (`^1.39.3`), without an override; `npm update` takes the newest release in those ranges. Mermaid,
the one consumer in the renderer bundle, imports only `isEmpty`, `memoize`, `merge` and `clone` from
`es-toolkit/compat`. The changelog from 1.46.0 to 1.54.0 touches them by fixes towards Lodash's behaviour
(`isEmpty` on functions with own enumerable properties, `clone` of a `DataView`'s offset and length) and a faster
`merge`; the behaviour changes it lists for 1.54.0 (`throttle`, `round`, `before`/`after`/`curry` with `this`, and
several `compat` functions) are in functions Mermaid does not import. postcss-selector-parser's docs override
moves from 7.1.6 to 7.1.8 (GHSA-67xj-gfww-g738). domutils stays on 3.2.2 and 2.8.0, reviewed in `TRIAGE.md`.

Two dependency-specific overrides are deliberately bounded:

- Monaco remains on 0.55.x because its current YAML worker manager imports that line's legacy ESM paths.
  The `monaco-editor@0.55.1` override replaces Monaco's exact older 3.x `dompurify` dependency with DOMPurify 3.5.1
  (#2814: 3.5.0 fixes GHSA-hrxw-jjj6-2g2j, a `SAFE_FOR_TEMPLATES` bypass; 3.4.18 fixed GHSA-qm7q-q8h9-jg8q, #2793).
  3.5.1 is the newest release and carries 3.5.0's fixes plus corrections to its new root handling; neither changes
  `sanitize()`, `addHook()` or `removeAllHooks()`. Their behaviour changes touch only `SAFE_FOR_TEMPLATES`, `IN_PLACE`,
  DOM-node input, custom elements outside HTML, `WHOLE_DOCUMENT`, a nested `sanitize()` from a hook and the
  `RETURN_DOM` types, and no consumer here passes those options (Mermaid passes strings with its default config; the
  app sets no `dompurifyConfig`). Mermaid's `^3.3.3` dedupes onto the pin. This is a minor update of the same 3.x API
  and changes no editor/worker API.

  The override does not reach the sanitizer Monaco runs. Monaco 0.55.1's ESM build imports its own vendored DOMPurify
  3.2.7 (`esm/vs/base/browser/dompurify/dompurify.js`) and never loads the package, so the override is the copy the lock
  and the scan see, while Monaco's hover and markdown sanitizer stays on 3.2.7. The residual risk is low: that
  sanitizer passes no `SAFE_FOR_TEMPLATES`, so the bypass fixed in 3.5.0 is out of its reach, and since #2823 the
  editor fetches no schema (`enableSchemaRequest` is `false` for JSON and YAML in `frontend/app/monaco/monaco-env.ts`,
  guarded by `frontend/moltenterm-shell/build/monaco-no-network.test.ts`). The text that reaches it is then the
  comments and documentation of the files the developer opens and the descriptions of the schemas the app bundles,
  never a document the editor fetched on its own. The gap closes when a Monaco release vendors a patched copy; the
  override and this paragraph must be rechecked when upgrading Monaco.

  A real YAML-file smoke exposed an existing integration gap: the worker manager passes legacy worker descriptors
  to the new raw `editor.createWebWorker` API. YAML alone receives Monaco's exported descriptor compatibility bridge;
  no global API is replaced. The browser check must obtain actual YAML diagnostics and render an HTML hover through
  Monaco's vendored sanitizer, rather than treating a successful bundle as execution evidence.
- AI SDK provider-utils 3.0.41 pins the obsolete Undici 5 line. Only this exact consumer is redirected to patched
  Undici 6.29.1, which supports Node >=18.17, below the project's Node 22 minimum. Inspection of its published
  `dist/index.mjs` shows the server-only downloader uses `new Agent({connect:{lookup}})` and `fetch(input,
  {...init,dispatcher})`; those APIs are retained in Undici 6. The consumer's DNS-address rejection remains intact.
  Validate actual Agent/fetch streaming and rejection of private download addresses before removing this override
  or changing either version. This does not grant an exception for any Undici advisory.

minimatch and glob are moved by range overrides (#1913). GHSA-g3hv-75wg-m249 (minimatch `>=7.0.0 <11.0.1`) and
GHSA-3g3m-2fjr-6pw4 (glob `>=9.0.0 <=14.0.1`) have no fix on the 9.x and 10.x lines, and no current release of a
consumer asks for a fixed one. The root `package.json` overrides `minimatch@>=7.0.0 <12.0.0` to 11.0.4 and
`glob@>=9.0.0 <15.0.0` to 14.0.3 (both have moved since, as told below). npm applies a ranged key to every dependency whose requested range meets it: the
`^9`/`^10` requests move, while the 3.x and 5.x copies (outside the advisory, on an older API) and glob 7 keep their
versions. Each key's range must contain its own value: npm 10.9.2 matches a key against the edge's current spec,
which is the override's value once applied, so a key bounded at the advisory's fix (`<11.0.1`) drops the override
on the next reload (glob stayed 10.5.0 under unified-engine). With an existing lock, `npm install` also left the
hoisted glob 10.5.0 in place, invalid; `npm update glob` replaced it, and a clean `npm ci` reproduces the tree. Both
are qualified compatibility exceptions outside the consumers' declared ranges:

- minimatch 11 matches each path portion with a `Matcher` in place of a `RegExp`, and removes `makeRe()`,
  `Minimatch#regexp` and `matchOne()`. The consumers moved here use only `minimatch()`, `minimatch.match()`,
  `new Minimatch()`, `Minimatch#match(path, partial)`, `negate` and `set` (tested for non-string items):
  @electron/universal 2.0.3 (`matchBase` allow lists), app-builder-lib 26.17.0 (`fileMatcher.js`, `util/filter.js`),
  @typescript-eslint/typescript-estree 8.56.1 (`allowDefaultProject`, unused by this configuration) and
  @npmcli/map-workspaces 3.0.6.
- glob 10 recognises a pattern portion by `instanceof RegExp`, so it cannot run on minimatch 11: glob 14 is the line
  built for it. Its consumers, @npmcli/map-workspaces 3.0.6, @npmcli/package-json 5.2.1 and unified-engine 11.2.2
  (remark-cli, eslint-mdx), call `glob()` and `hasMagic()` with `cwd`, `ignore`, `nocase` and `mark`, which glob 14
  keeps. None passes the removed `debug` option.

The qualification compared each consumer before and after on the same tree. The unsigned arm64 app directory and a
universal merge (both wavesrv binaries in each architecture, so @electron/universal reaches its `x64ArchFiles`,
`singleArchFiles` and plist calls) built by electron-builder hold the same files and app.asar entries, byte for
byte, except the packaged `package.json`, which carries the two new overrides, and the `ElectronAsarIntegrity` hash
that follows it in the Info.plist files. Workspace discovery, package normalisation (`directories.bin`,
`directories.man`, `gypfile`, readme), docs globs, remark-cli and eslint-mdx on the docs, and the electron-builder
file filters give the same results. A new consumer of an affected line is moved too: qualify it when it enters the
lock, and drop each override once every consumer asks for a fixed version.

The glob override moved to 14.0.6 for GHSA-qxr8-q827-836c (#2720: ignore patterns expanded braces without the
`braceExpandMax` bound applied to the search patterns; affected `>=13.0.5 <=14.0.5`). 14.0.6 asks for
`minimatch ^11.0.5`, but the minimatch override keeps it on 11.0.4, one more step outside a declared range. The fix
needs only what 11.0.4 already has: the `braceExpandMax` option, which 11.0.4 hands to brace-expansion 5.0.12 as its
`max` bound and checks while it builds the glob parts, and `escape(…, { magicalBraces })`, which glob's `Ignore`
uses for its root. A local check built glob 14.0.6's `Ignore` over eight groups of ten alternatives (10^8 expansions)
on that tree and got 10,000 matchers in under 100 ms. Moving minimatch to 11.0.5 or later, which also serves
app-builder-lib, @electron/universal and typescript-estree, needs its own qualification and is not part of this fix.
The minimatch override then moved to 11.0.8 (#2738: GHSA-cf2h-pxjq-68xw, GHSA-c859-jr93-m5j4, GHSA-hqmv-qgp3-jx75) and
to 11.0.10 (#2830: GHSA-3924-r96c-gp9w, a proto key bypassing the shared matcher cache's weighting), both patches of the 11.0 line
with the same dependencies and the same API.

It then moved to 11.0.25 (#3164: GHSA-p9q2-3w37-w9wr, the row merge keyed every row again after each merged portion).
11.0.25 is the first fixed release and the oldest one (2026-12-25); 11.0.26 to 11.0.31, published over the four days
after it, change matching rules and fix no published advisory. The package now loads a bundled, minified build
(`dist/*/index.min.js`) with the same exports, and asks for `brace-expansion ^5.1.6` and
`@isaacs/nonrecursive-glob-match ^1.1.13`, which only it uses. 11.0.10 and 11.0.25 gave the same answer to 3,330,288
`Minimatch#match` calls: 36 patterns (the ones of `electron-builder.config.cjs`, electron-builder's own excludes and
brace and extglob forms), the options the consumers pass, with and without `partial`, over every tracked file and
folder and a set of packaged paths. The advisory's 6.5 KB pattern compiled in 6.7 s on 11.0.10 and 0.6 s on 11.0.25.
npm 10.9.2 does not move the hoisted copy when the override changes: it adds a nested one per consumer instead
(`npm install` and `npm update` alike). The three lock entries were set to the registry's versions and integrity, and
npm settles the result without a change.

The glob override moved to 14.0.9 (#3180: GHSA-hp5p-9wvv-f553, fixed in 14.0.8, and GHSA-c2rc-mfgr-7g6v, fixed in
14.0.9). It is the latest release of the 14 line, with the same exports and dependencies, and asks for
`minimatch ^11.0.8`, which the minimatch override meets. 14.0.6 and 14.0.9 gave the same result to 315 searches: 15
patterns, the options the consumers pass (`cwd`, `ignore`, `nocase`, `mark`), over `docs/`, `security/` and a tree of
directories named with glob characters. On both advisories' cases, 14.0.6 returned the ignored file and 14.0.9 did not.
14.0.9 keeps GHSA-ph72-6qx5-m2gq, fixed only in glob 15.

The override then moved to 15.0.5, the first release that fixes it, and its key to `glob@>=9.0.0 <16.0.0` (#3181). glob 15
removes the stream functions, changes what the iterators return and drops Node 18. The three consumers call only
`glob()` and `hasMagic()`, which stay. 15.0.5 asks for `minimatch ^11.0.13`, which the 11.0.25 override meets, and for
path-scurry 4, which only it uses and which needs no lru-cache: the lock moves path-scurry to 4.1.2, the version 15.0.5
was built with, and loses the nested lru-cache 11.5.3. 14.0.9 and 15.0.5 gave the same workspaces (four workspace
lists), the same package normalisation (`directories.bin`, `directories.man`, readme, `gypfile`), the same matches of 14
patterns with and without `mark`, `nocase` and `ignore`, and the same unified-engine file search; only the order of the
entries that `directories.bin` expands to changed. 15.0.6 and later change matching rules. Two more low advisories cover
15.0.5: GHSA-w4g8-mp59-hhc3 (a custom `ignore` object, fixed in 15.0.14), which `TRIAGE.md` reviews, and
GHSA-c239-qjhw-c3qg (`includeChildMatches: false`, fixed in 15.0.20), which npm did not report on 2026-12-31; no consumer
passes either option. Qualify 15.0.20 or later with the same comparison once it has aged.

js-yaml moved to 4.3.3 and ws to 8.23.2 and 7.5.15 in the lockfile alone (#3180), the first fixed release of each line.
js-yaml 4.3.2 and 4.3.3 gave the same `loadAll` and `dump` results on the repository's 119 YAML documents and front
matters; a 120 KB document of the advisory's shape gave 160 MB of keys on 4.3.2 and 1 KB on 4.3.3. Compressed and
fragmented messages echo unchanged on both ws lines; the advisory's timed frames stopped a server on 8.23.0 with a
`TypeError` and not on 8.23.2. They did not stop 7.5.14 in that check, so 7.5.15 rests on the advisory's own range.
ws then moved to 8.23.4 and 7.5.16 (#3181, `TRIAGE.md`). 8.23.3 makes the opening handshake stricter about extension
replies; wavesrv's upgrader negotiates no extension, so the application's connection does not meet those rules.

semver 7 moved to 7.8.6 for GHSA-rfgr-cjwv-66j6 (#2991). Two consumers hold it back: electron-updater 6.8.9 and
app-builder-lib 26.17.0 ask for `~7.7.3`, as their newest stable releases on 2026-12-16 do (6.8.12 and 26.18.1), and
the 7.7 line has no fix. An override scoped to each moves its `>=7.0.0 <8.0.0` requests to `^7.8.6`; the semver 5 and 6
copies below app-builder-lib are outside that key and follow their own fixed lines. The value is a range, not an exact
pin, so these two do not hold the shared copy back at the next fix. The keys name no version: npm refuses a nested
override whose key differs from the range of a direct dependency (`EOVERRIDE`), which electron-updater is. Qualification
between 7.7.3 and 7.8.6:

- electron-updater, the one of the two that ships, calls only `parse`, `valid`, `prerelease`, `eq`, `gt`, `lt`, `lte`
  and `rcompare`. Those functions are the same code in both versions; the `SemVer` class changed only in `inc()`.
- app-builder-lib also calls `validRange`, `satisfies`, `coerce`, `clean` and `gte`, over the dependency ranges of the
  packages it collects. The range parser changed for `includePrerelease` (which it never passes), build metadata in a
  range and an x-range with a number after a wildcard.
- Both versions gave the same answer to 4,049,786 calls of these functions: every range of the lockfile (1,106) against
  every locked version and a few prerelease, build and invalid ones (658). The crafted 32,000-character range took
  3.5 s on 7.7.3 and under 1 ms on 7.8.6.

Drop each override once its package asks for semver 7.8.6 or later.

Lock resolution initially hit npm 10.9.2's internal Arborist `edgesOut` null error when introducing Vitest 4.
An isolated npm 11.16.0 resolved the peers; npm 10.9.2 then reconciled the lock and reproduced clean `npm ci`.
The project and security scanner retain npm 10.9.2. No global npm or another worktree's installation was changed.

Go and standalone Tsunami pinned Go 1.26.10 (#941: GO-2026-6809, crypto/x509, fixed in 1.26.10). The SSH, image, HTTP, module, text, telemetry, gRPC and fuzzy-search
updates eliminate the host's reachable findings. gRPC 1.83.1 was rejected by the fresh scanner and replaced by
1.83.2. Cross-target source scans and native release builds remain necessary; a host result is not all-platform evidence.

Both now pin Go 1.26.11 (#2225: GO-2026-6859, net/http MaxBytesReader header race that can crash an HTTP/1 server,
fixed in 1.26.11). Only the toolchain moved: no module requirement changed.

golang.org/x/crypto was pinned to the untagged `v0.58.1-0.20261009181718-2f1f834330b2` (#2122), the fixed version of
GO-2026-5932. No release was tagged past v0.58.0 (2026-11-09). That commit, 2f1f834330b2, is the only one on top of
v0.58.0 and only adds `openpgp/go.mod`, which carves the deprecated OpenPGP packages out into their own module: the
module tree is v0.58.0's minus `openpgp/`, with the same `go.mod` (same go.mod hash in `go.sum`), and no package of
either Go graph imports OpenPGP.

Both now pin Go 1.26.12 and the root module moves golang.org/x/net to v0.64.0 (#2958: GO-2026-7037, GO-2026-7039,
GO-2026-7049, GO-2026-7051, GO-2026-7052; media type and multipart parsing, HTTPS proxy HTTP/2 pooling, IDNA CPU,
ReverseProxy trailers; stdlib fixed in 1.26.12, x/net in 0.64.0). x/net v0.64.0 requires x/crypto v0.60.0, x/sys
v0.50.0, x/term v0.48.0 and x/text v0.44.0, so those move with it (x/mod v0.42.0 and x/sync v0.25.0 with x/tools'
graph); x/crypto is back on a tagged release. The SSH changes past v0.58.0 were qualified for the connection code
(`pkg/remote`): DSA (`ssh-dss`) host and user keys are no longer parsed or negotiated (they were never in the default
algorithms, and OpenSSH 10 removed DSA), so a server whose only host key is DSA, or an `id_dsa` user key, no longer
connects; a known_hosts file now skips lines it cannot parse instead of failing whole, and fails only when it has no
valid line, which can make a host reachable that a stray bad line used to block but never accepts a key that no valid
line matches; ML-DSA/Ed25519 composite keys are added after every existing algorithm, so the negotiated algorithms are
unchanged for existing hosts.
