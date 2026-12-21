# Remaining dependency findings — #810 / #861

Reviewed 2026-10-17, renewed 2026-11-09 (#2122). Owner: **AGachet**. Review again by **2027-02-03**, sooner if
input paths, callers, dependency versions or advisory metadata change. `dependencies.json` binds each assessment to
the exact advisory fingerprint, affected range, locked occurrence/version, surface, reachability and listed targets.
There are **no accepted high-impact exceptions**. A changed advisory or a new Go package/symbol trace must be reviewed
again.

The 2026-11-09 renewal (#2122) reran the full scan on develop (`7f2ffca4f`): 24 vulnerable npm package entries, 22
normalized occurrences (13 npm, and GO-2026-5932 on 9 Go scopes), all matched by a review. The braces and sprintf-js
advisories have been withdrawn and npm no longer reports them; GO-2026-5932 is fixed by the x/crypto bump
(`UPGRADES.md`), after which the scan reports the 13 npm occurrences only. Every remaining finding is a docs or
build tool with no fix inside its consumer's range: Docusaurus 3.10.2, the latest release, still asks for
copy-webpack-plugin ^11 and css-minimizer-webpack-plugin ^5 (serialize-javascript ^6), tinypool ^1.0.2 and sharp
^0.32.3; sockjs 0.3.24, the latest, asks for uuid ^8.3.2; deepmerge 4.3.1 is the latest. The locked versions, the
callers below (rechecked in the published @docusaurus/core 3.10.2, copy-webpack-plugin 11.0.0,
css-minimizer-webpack-plugin 5.0.1, @rollup/plugin-node-resolve 16.0.3, @svgr/plugin-svgo 8.1.0 and sockjs 0.3.24)
and the docs boundary (no workflow builds or deploys the docs; `docs/package.json` and `docs/docusaurus.config.ts`
unchanged since the previous review, the pages only gained reviewed repository content) are the same, so each review
keeps its reason with a new date.

On 2026-11-17 GitHub reviewed GHSA-fc5q-39xc-vjpf (picomatch, no fixed version) and every full scan blocked on its
seven occurrences (#2348). Each is reviewed below as nonapplicable. The deepmerge advisory was withdrawn the day
before (below), so the scan on develop (`17f23a0c2`) now reports 19 npm occurrences, all matched by a review.

The 2026-10-17 npm audit reported 61 vulnerable package/meta-vulnerability entries. They resolved to **15 distinct
GHSA IDs / 18 leaf occurrences**; the full parent graph remains in the raw report. Go reported **GO-2026-5932** at module
level in the root graph, with no affected-package or called-symbol finding; standalone Tsunami has none on the scanned
targets. These numbers describe scanner evidence, not an exploit count or a claim that every dependency is safe.

## Runtime callers

- [KaTeX / GHSA-238p-pmpm-9mq7](https://github.com/advisories/GHSA-238p-pmpm-9mq7): #1602 replaces the affected
  0.16.47 occurrence with 0.18.10, outside the affected range. The original condition required a separate existing
  prototype-pollution primitive or attacker control of an options prototype; neither was established in these paths.
  The exact override is outside the current consumers' declared ranges and must be requalified when they change;
  see `UPGRADES.md`. Existing Streamdown math formatting and MathML stripping is tracked separately in #1610.

No shipped-runtime finding remains: the sprintf-js advisory was withdrawn and GO-2026-5932 is resolved by upgrade
(both below).

## Application build tooling

| Locked dependency / advisory | Concrete condition and current caller | Disposition / owned action |
| --- | --- | --- |
| tar 7.5.24, single occurrence (node-gyp 12.4.0 under @electron/rebuild 4.2.1, app-builder-lib 26.17.0); 16 extraction advisories fixed only in tar 8: [GHSA-3wwj-8j6r-q339](https://github.com/advisories/GHSA-3wwj-8j6r-q339), [GHSA-4pf9-5fpx-xmr6](https://github.com/advisories/GHSA-4pf9-5fpx-xmr6), [GHSA-6wwr-g865-f46r](https://github.com/advisories/GHSA-6wwr-g865-f46r), [GHSA-gvrf-jx37-rjv5](https://github.com/advisories/GHSA-gvrf-jx37-rjv5), [GHSA-hqgx-p3r3-2cfg](https://github.com/advisories/GHSA-hqgx-p3r3-2cfg), [GHSA-jmj2-9c5q-vw73](https://github.com/advisories/GHSA-jmj2-9c5q-vw73), [GHSA-mhqm-9wj8-w7r4](https://github.com/advisories/GHSA-mhqm-9wj8-w7r4) (symlink containment), [GHSA-ffhw-4r4q-5cwv](https://github.com/advisories/GHSA-ffhw-4r4q-5cwv), [GHSA-mpg7-vg3p-wc3m](https://github.com/advisories/GHSA-mpg7-vg3p-wc3m), [GHSA-p96f-8xj2-g85p](https://github.com/advisories/GHSA-p96f-8xj2-g85p), [GHSA-qv2w-fc3h-pm27](https://github.com/advisories/GHSA-qv2w-fc3h-pm27), [GHSA-rgjp-p5j7-w36x](https://github.com/advisories/GHSA-rgjp-p5j7-w36x), [GHSA-wpwg-r92p-fjjh](https://github.com/advisories/GHSA-wpwg-r92p-fjjh) (header parsing), [GHSA-72fp-85cc-g945](https://github.com/advisories/GHSA-72fp-85cc-g945), [GHSA-7c32-79xj-j3jp](https://github.com/advisories/GHSA-7c32-79xj-j3jp), [GHSA-98v3-7xjr-fg83](https://github.com/advisories/GHSA-98v3-7xjr-fg83) (crash, exhaustion, deadlock) (#2746, 2026-12-02) | Each needs an **attacker-crafted archive** reaching `tar.x`, `Unpack` or the parser. The only two extractions read pinned release artefacts: node-gyp's `install.js` extracts the headers tarball of the locked Electron 45.8.2 from the default `https://www.electronjs.org/headers` over HTTPS (no `dist-url`, `disturl`, `headerURL` or `tarball` in the repository), keeps only `.h`/`.gypi` entries and checks the bytes against Electron's `SHASUMS256.txt`; app-builder-lib's `electronGet.js` extracts only electron-builder toolsets (linux-tools-mac, the AppImage tools) whose sha256 is pinned in its source and verified by `@electron/get` before extraction. Both come from the publishers whose Electron binary and build tools the build already executes; no repository script extracts a user-, network- or pull-request-supplied archive. GHSA-mpg7's postinstall path is npm's own bundled tar on Windows, not this occurrence. GHSA-ph3c-p786-j4rp is fixed by the lock moving from 7.5.22 to 7.5.24. tar 8 (8.0.2 for GHSA-7c32) is the only other fix, and node-gyp 13.1.0 and app-builder-lib 26.18.0, the latest, still require tar ^7.5.7. | Condition nonapplicable; move to tar 8 when both consumers accept it, reassess if a build tool or script starts extracting an archive that is not a pinned release artefact or a header URL or toolset override is added. |
| tar 7.5.24, same occurrence; [GHSA-9hmx-4f52-v64x](https://github.com/advisories/GHSA-9hmx-4f52-v64x) (decompressed chunks and zero-size entries buffered without bound), [GHSA-xm6h-2993-3ch9](https://github.com/advisories/GHSA-xm6h-2993-3ch9) (quadratic memory in `PathReservations.getDirs()` from a deep symlink `linkpath`) (#2784, 2026-12-02) | Both need an **attacker-crafted archive** fed to `tar.x`/`tar.t` (compressed chunks that inflate within the ratio limit, or a GNU LongLink `linkpath` thousands of segments deep). The same two extractions as the row above read only pinned release artefacts (the Electron 45.8.2 headers checked against `SHASUMS256.txt`, electron-builder toolsets with a pinned sha256); no repository script extracts or lists a user-, network- or pull-request-supplied archive, and at worst a crafted archive would exhaust the memory of a local build step. tar 7.5.24 is still the latest 7.x; tar 8.0.0 is the only fix, and node-gyp 13.1.0 and app-builder-lib 26.18.0, the latest on 2026-12-02, still require tar ^7.5.7. | Condition nonapplicable; same owned action as the row above. |
| tar 7.5.24 (was 7.5.22 when reviewed), same occurrence; [GHSA-25mm-r35j-6hgm](https://github.com/advisories/GHSA-25mm-r35j-6hgm) (#2742, 2026-12-01) | The stream never ends after a failing entry only in the **synchronous stream** extractor: a directly constructed `UnpackSync`, or the stream of `tar.x({ sync: true })` without `file`. node-gyp's `install.js` calls the async `tar.extract({ file, … })` and pipes the downloaded headers into the async `tar.extract({ … })` stream; app-builder-lib's `electronGet.js` calls the async `tar.extract({ file, cwd, strip })` and `archive.js` only `tar.create`. None passes `sync: true` or constructs `UnpackSync`, and the advisory excludes the async and file-based paths. `frontend` and `emain` import no tar. The only fix is tar 8.0.0, a new API (web streams, no `sync` option, no callbacks), so an override would break both consumers. | Condition nonapplicable; move to tar 8 when node-gyp and app-builder-lib support it, reassess if a build tool starts a synchronous stream extraction. |
| tar 7.5.24, same occurrence; [GHSA-9239-v992-p74f](https://github.com/advisories/GHSA-9239-v992-p74f) (`maxDecompressionRatio` checked after zlib has inflated a chunk, zstd/brotli bombs, bytes buffered after the EOF marker) (#2830, 2026-12-05; re-reviewed in #3051, 2026-12-21, after npm republished the advisory record: source 1251643 became 1253684, with the same title, severity, CWE, CVSS, range, vectors and fixed version) | Needs an **attacker-crafted archive** fed to `tar.t`/`tar.x`. The same two extractions as the rows above read only pinned release artefacts (the Electron 45.8.2 headers checked against `SHASUMS256.txt`, electron-builder toolsets with a pinned sha256); no repository script extracts or lists a user-, network- or pull-request-supplied archive (the only other extraction, `.github/actions/setup-task/install.sh`, runs the system `tar` on a Task release checked against a pinned sha256), and at worst a crafted archive would exhaust the memory of a local build step. tar 7.5.24 is still the latest 7.x; tar 8.0.0 is the only fix. On 2026-12-21 app-builder-lib 26.18.0, the latest, still requires tar ^7.5.7; node-gyp 13.2.0 now asks for tar ^8.0.2, but @electron/rebuild 4.2.1, the latest, still pins node-gyp ^12.2.0, so no consumer can take tar 8 yet. | Condition nonapplicable; same owned action as the rows above. |
| tar 7.5.24, same occurrence; [GHSA-343g-5v7x-x325](https://github.com/advisories/GHSA-343g-5v7x-x325) (hardlink/symlink `linkpath` from a GNU `'K'` long-linkpath record), [GHSA-5qxq-cgm8-6j7r](https://github.com/advisories/GHSA-5qxq-cgm8-6j7r) (symlink `linkpath` from a PAX record): quadratic `PathReservations.getDirs()` in the async extractor, uncatchable out-of-memory abort (#2881, 2026-12-08) | The same vector as GHSA-xm6h-2993-3ch9 above: both need an **attacker-crafted archive** with a link entry whose `linkpath` is thousands of segments deep, fed to the async `tar.x`/`Unpack`. The same two extractions as the rows above read only pinned release artefacts (the Electron 45.8.2 headers checked against `SHASUMS256.txt`, electron-builder toolsets with a pinned sha256); no repository script extracts a user-, network- or pull-request-supplied archive, `frontend` and `emain` import no tar, and at worst a crafted archive would abort a local build step. tar 7.5.24 is still the latest 7.x; tar 8.0.0 is the only fix, and node-gyp 13.1.0 and app-builder-lib 26.18.0, the latest on 2026-12-08, still require tar ^7.5.7. | Condition nonapplicable; same owned action as the rows above. |
| glob 7.2.3, two occurrences (under @electron/asar 3.4.1 and under rimraf 2.6.3); [GHSA-c6wh-w8c3-cv3g](https://github.com/advisories/GHSA-c6wh-w8c3-cv3g) (absolute `ignore` pattern dropped when the root or cwd contains braces) (#2830, 2026-12-05) | Needs the **`ignore` option**. @electron/asar reaches glob only from `createPackageWithOptions` (`crawl(src + '/**/*', globOptions)`); app-builder-lib calls only `createPackageFromStreams` and `statFile`, which never reach it, and @electron/universal's universal macOS merge calls `createPackage` and `createPackageWithOptions(…, { unpack })` with no `globOptions`, so glob gets `{ dot: true }`. rimraf 2.6.3 calls `glob(p, { nosort: true, silent: true })`, and its only caller (temp under electron-winstaller) is loaded only for a Squirrel.Windows target, which `electron-builder.config.cjs` does not build (nsis, msi, zip). No caller passes `ignore`, so no exclusion exists to bypass. The fix, glob 14.0.6, is the line @electron/asar 4 is built on; app-builder-lib 26.18.0 still pins @electron/asar 3.4.1, and electron-winstaller 5.4.4 still asks for temp ^0.9.0 (rimraf 2). | Condition nonapplicable; move to @electron/asar 4 when app-builder-lib accepts it, drop with electron-winstaller's rimraf 2 chain, reassess if a caller starts passing `ignore` or a Squirrel.Windows target is added. |
| css-what 7.0.0 under svgo 4.1.0 (root devDependency); [GHSA-2xp8-p559-r942](https://github.com/advisories/GHSA-2xp8-p559-r942) (`parse()` stack overflow on deeply nested selectors), [GHSA-4x64-245j-54h4](https://github.com/advisories/GHSA-4x64-245j-54h4) (raw delimiters re-emitted by `stringify()`), [GHSA-9j36-46c5-8qff](https://github.com/advisories/GHSA-9j36-46c5-8qff) (`stringify()` stack overflow) (#2924, 2026-12-10) | All three need an **untrusted selector**: nested thousands of levels deep for `parse()`, or serialised back with `stringify()` into a stylesheet. svgo runs only in the renderer production build, through vite-plugin-image-optimizer 2.0.3 (`electron.vite.config.ts`, `apply: "build"`), over the bundle's SVG files and `public/`; its `lib/style.js` and `removeDeprecatedAttrs` call `csswhat.parse` and `isTraversal` on the selectors of those files' `<style>` elements, and css-select 6.0.0 parses the same selectors. Neither calls `stringify`: svgo writes styles back through csso/css-tree. Six repository SVGs carry a `<style>` element, none with a selector-valued pseudo-class; no user-, network- or pull-request-supplied SVG reaches the build, and a crafted asset would at worst stop a local build. `frontend`, `emain` and the Tsunami frontend import no css-what, css-select or svgo. The only fix is css-what 8.1.0, an ESM-only major (Node >=20.19) that svgo 4.1.0, the latest, still excludes with `css-what ^7.0.0` and `css-select ^6.0.0`. | Condition nonapplicable; move to css-what >=8.1.0 when svgo accepts it, reassess if the build optimises SVG files that are not reviewed repository assets or a tool starts serialising selectors. |
| plist 3.1.0, single occurrence (app-builder-lib 26.17.0, @electron/osx-sign 1.3.3, @electron/universal 2.0.3); [GHSA-rwwr-mcmf-whxp](https://github.com/advisories/GHSA-rwwr-mcmf-whxp) (exponential resolution of shared references in the binary property-list parser) (#3058, 2026-12-22) | Needs a crafted **binary** property list handed to `parseBinary`. The locked 3.1.0 has no binary parser: `lib/parse.js`, its only parser, hands the text to @xmldom/xmldom and walks the XML elements, and neither `parseBinary` nor `bplist` appears in the installed package; the XML format has no object references. The callers, electron-builder's macOS packaging, parse the Info.plist and entitlements files of the app being built, the output of Xcode's `actool` and the developer's own provisioning profile, all as text. `frontend` and `emain` import no plist. The fix, plist 5.0.1, is an ESM-only major; app-builder-lib 26.18.0, the latest on 2026-12-22, pins plist 3.1.0 exactly. | Condition nonapplicable (the vulnerable code is absent from the locked version); move to plist >=5.0.1 when the three consumers accept it, reassess if the locked plist becomes a version below 5.0.1 that has a binary parser. |

## Documentation/tooling boundary

The resolved paths below originate only in the `docs` workspace. The Taskfile's `docsite:build:public` is a separate
task. `package` builds the renderer/backend/Tsunami; it does not run the docsite task, and electron-builder's file list
does not ship the docs Node graph. No repository workflow deploys a Docusaurus server. Production output is static;
the optional `docusaurus start/serve` commands are developer tools, not an app endpoint.

This does **not** make build dependencies harmless. `npm ci` installs the workspace graph, including Sharp's native
installer; that installer downloads/builds its library and does not decode docs assets. An explicit docs build later
executes repository configuration, MDX and plugins with the developer's privileges. Reviewed repository sources/assets
are its input boundary. Never treat an image's filename extension as content validation, or run unreviewed docs/code
with signing/publishing credentials. If docs become an upload service, accept untrusted assets/configuration, gain
prototype-pollution input, or run in a credential-bearing deploy pipeline, reassess before enabling that path.

| Locked dependency / advisory | Concrete condition and current caller | Disposition / owned action |
| --- | --- | --- |
| serialize-javascript 6.0.2; [GHSA-5c6j-r48x-rmvq](https://github.com/advisories/GHSA-5c6j-r48x-rmvq) | Resolved through copy-webpack-plugin 11. Docusaurus's StaticDirectoriesCopyPlugin supplies only owned from/to/info patterns, with no transform/cache callback. Vulnerable spoofed RegExp/Date serialization plus later evaluation is not this path; serialized cache keys elsewhere are strings, not evaluated JavaScript. | Condition nonapplicable; update the docs copy-plugin/serializer chain to >=7.0.5. |
| serialize-javascript 6.0.2; [GHSA-qj8w-gfj5-8c6v](https://github.com/advisories/GHSA-qj8w-gfj5-8c6v) | Crafted array-like objects/prototypes can exhaust CPU during serialization. There is no anonymous object input to the docs build configuration/cache options. | Low-impact docs follow-up: qualify the same serializer update; reassess any external object/config source. |
| serialize-javascript 6.0.2; [GHSA-m5mm-p8h7-m29v](https://github.com/advisories/GHSA-m5mm-p8h7-m29v) | XSS needs attacker-controlled function source text (a spoofed `toString()` ending in `</script`) whose serialized output is then embedded in an HTML `<script>` element. copy-webpack-plugin 11 hashes serialized owned options into cache keys; css-minimizer-webpack-plugin 5 passes owned minimizer options to its workers. Neither embeds the output in page markup. The fix exists only in 7.1.3, a major bump behind @docusaurus/core's ranges. | Condition nonapplicable; update the same docs serializer chain to >=7.1.3 on the owned review date. |
| Sharp 0.32.6, **two occurrences** under @docusaurus/lqip-loader and @docusaurus/plugin-ideal-image; [GHSA-f88m-g3jw-g9cj](https://github.com/advisories/GHSA-f88m-g3jw-g9cj), [GHSA-rgj7-g3m4-5g8c](https://github.com/advisories/GHSA-rgj7-g3m4-5g8c), [GHSA-wq5f-xc86-pv6w](https://github.com/advisories/GHSA-wq5f-xc86-pv6w) | Native libvips/libheif/librsvg defects matter when decoding malicious image bytes; some conditions permit code execution on Linux. Both copies decode tracked docs assets during the explicit docs build, with no upload, remote-fetch or product-preview path to these copies. The plugin's PNG/JPEG extension rule alone does not establish safety. | Retain **applicable, low current exposure** docs follow-ups under the reviewed-source boundary, not a generic RCE waiver. Qualify both consumers on Sharp >=0.35.5 and native docs image output. If untrusted images are accepted or the build boundary changes, treat as high-impact developer exposure and block. |
| Tinypool 1.1.1; [GHSA-5gmw-xhrv-c9v3](https://github.com/advisories/GHSA-5gmw-xhrv-c9v3) | Docusaurus SSG constructs the worker filename from its own __dirname/ssgWorkerThread.js, fixed worker_threads options and site params. Existing Object.prototype execArgv/env pollution could still inject worker options: no identified anonymous pollution source feeds this build-only pool. Vitest 4 does not use this locked Tinypool occurrence. | Retain a low current exposure docs follow-up, with the pollution prerequisite explicit. Qualify Docusaurus/Tinypool >=2.1.2; discovery of an input primitive or credential-bearing docs build requires blocking high-impact review. |
| Tinypool 1.1.1; [GHSA-85c8-ppgw-ccpr](https://github.com/advisories/GHSA-85c8-ppgw-ccpr) | Docusaurus core/lib/ssg/ssgExecutor.js calls pool.run(task) **without a second options object**. The advisory explicitly excludes this invocation shape; its exploit needs a caller-provided run options object plus inherited filename. | Condition nonapplicable; same owned Tinypool follow-up. A future second run argument cannot inherit this rationale. |
| uuid 8.3.2 under sockjs; [GHSA-w5hq-g745-h8pq](https://github.com/advisories/GHSA-w5hq-g745-h8pq) | SockJS transport imports only v4 and invokes uuidv4() without a caller buffer/offset. The affected paths are v3/v5/v6 with external output buffers. The app's direct uuid is separately patched. | Condition nonapplicable; update the docs SockJS chain when compatible. |
| picomatch 4.0.4 (root, application build/test tooling) and **six 2.3.2 copies** in the docs workspace (under @docusaurus/core, anymatch, jest-util, micromatch, unified-args and webpack-dev-server); [GHSA-fc5q-39xc-vjpf](https://github.com/advisories/GHSA-fc5q-39xc-vjpf) (#2348, 2026-11-17) | The ReDoS needs an attacker-supplied **pattern**, a single-branch repeated extglob such as `+(*)`, matched against a crafted string; a crafted path matched against a fixed pattern is not the condition. 4.0.4 serves vite 6, @rollup/pluginutils, fdir, tinyglobby, vitest 4 and @parcel/watcher: their patterns are the repository's literals (vite/vitest configuration, `import.meta.glob` calls, plugin include/exclude), none an extglob, and the Vite dev server only matches request paths against fixed patterns. The docs copies compile Docusaurus, webpack-dev-server and chokidar options and the owned content globs; jest-worker 29.7.0 only calls jest-util's `isPromise`, never `globsToMatcher`; remark-cli (unified-args) is declared but no script or workflow runs it. The app bundles import no glob matcher. The shipped Tsunami scaffold installs @tailwindcss/cli outside the lockfile (so the scan does not see it), whose @parcel/watcher depends on picomatch: Tsunami runs the CLI without `--watch`, and the CLI (4.2.1 in the lockfile, 4.3.5 the latest of the scaffold's `^4.2.1`) subscribes to the watcher only in watch mode, with a directory and a callback and no `ignore` option, the only path into picomatch. 4.0.7 and 2.3.2 are the latest releases; no fix exists. | Condition nonapplicable on all seven occurrences; move to a fixed release when one ships, reassess if any caller compiles a pattern from outside input or Tsunami starts the Tailwind watcher. |
| css-what 6.2.2 (docs workspace); [GHSA-2xp8-p559-r942](https://github.com/advisories/GHSA-2xp8-p559-r942), [GHSA-4x64-245j-54h4](https://github.com/advisories/GHSA-4x64-245j-54h4), [GHSA-9j36-46c5-8qff](https://github.com/advisories/GHSA-9j36-46c5-8qff) (#2924, 2026-12-10) | Same conditions as the build-tooling row: an untrusted, deeply nested selector for `parse()`, or `stringify()` output re-emitted into a stylesheet. The callers are css-select 5.2.2 (svgo 3.3.5 under @svgr/plugin-svgo and postcss-svgo, over the docs' SVG imports and inline SVG in the docs CSS; node-html-parser 6.1.13 under @waveterm/docusaurus-og), cheerio-select 2.1.0 (cheerio under @docusaurus/plugin-content-blog) and renderkid's css-select 4.3.0 (pretty-error's own style selectors). Each calls only `parse` and `isTraversal`, never `stringify`, on Docusaurus and plugin literals or on reviewed docs assets; no workflow builds or serves the docs. The only fix is css-what 8.1.0, an ESM-only major outside the `^6` range of every docs consumer that Docusaurus 3.10.2 asks for. | Condition nonapplicable; move the docs chain to css-what >=8.1.0 when Docusaurus and its plugins accept it, reassess if a docs tool parses or serialises selectors from outside input. |
| parse5 7.3.0 (docs workspace; the two copies the application ships are locked to the fixed 8.1.1); [GHSA-wp8c-jm64-5g84](https://github.com/advisories/GHSA-wp8c-jm64-5g84) (`RangeError` on two consecutive low surrogates) (#3058, 2026-12-22) | Needs two consecutive **lone low surrogates** in the string handed to parse5. This occurrence is reached only through cheerio 1.0.0-rc.12 under @docusaurus/plugin-content-blog, a dependency of @docusaurus/theme-classic: its one call, `cheerio.load` in `lib/feed.js`, reads the built pages of blog posts to write the blog feed. `docs/docusaurus.config.ts` lists its plugins one by one, without a preset, and enables no blog, so the call never runs; if it did, it would read files decoded as UTF-8, which cannot give a lone surrogate. No workflow builds or serves the docs. Docusaurus 3.10.2, the latest on 2026-12-22, pins cheerio 1.0.0-rc.12, which asks for parse5 ^7.0.0, a line with no fixed release. | Condition nonapplicable; move to parse5 >=8.1.1 when Docusaurus takes a cheerio that accepts it, reassess if the docs enable the blog plugin or another package starts using this occurrence. |

These are owned dated reviews, not promises that future dependency graphs or deployments retain the same boundary.
The policy blocks unknown/new occurrences until reviewed, and expires these reviews even if an advisory disappears.
Advisory/version fingerprints do not detect a changed application input path or deployment configuration. Reviewers
must reassess those source/deployment changes even when scanner metadata remains identical.

## Withdrawn advisories

- sprintf-js 1.1.3; [GHSA-hp3w-g68c-fv3c](https://github.com/advisories/GHSA-hp3w-g68c-fv3c), withdrawn by GitHub
  on 2026-10-22, and braces 3.0.3; [GHSA-vfj7-8cjw-p6xm](https://github.com/advisories/GHSA-vfj7-8cjw-p6xm),
  withdrawn on 2026-10-23 (#2122). npm no longer reports either, so their dated dispositions are removed. No fixed
  version of either package exists; the two literal-format `sprintf` callers (`emain/emain.ts`,
  `frontend/app/store/ws.ts`) are unchanged. A republished advisory has a new fingerprint and blocks until reviewed.
- deepmerge 4.3.1; [GHSA-gcqx-w48m-w2h4](https://github.com/advisories/GHSA-gcqx-w48m-w2h4), reviewed as
  nonapplicable in #1209 and withdrawn by GitHub on 2026-11-16 (#2348). npm no longer reports it, so its dated
  disposition is removed. The only caller, `deepMerge({}, defaults)` in @rollup/plugin-node-resolve on its own frozen
  defaults, is unchanged; a republished advisory blocks until reviewed again.

## Not applicable to the pinned toolchain

- Go stdlib; [GO-2026-7038](https://pkg.go.dev/vuln/GO-2026-7038) (#2958, applicability review 2026-12-14). Its
  affected condition is `encoding/json` (`Unmarshal`, `Decoder.Decode`) and `encoding/json/v2` building error values
  without bound under the legacy error semantics. The Go vulnerability database (record modified 2026-12-11) lists one
  affected range: introduced `1.27.0-0`, fixed `1.27.5`. Both Go modules pin go 1.26.12 (`go.mod`, `tsunami/go.mod`;
  Task exports `GOTOOLCHAIN=go1.26.12`, CI reads `go-version-file: go.mod`), and no Go 1.26 release is in the range.
  The JSON decoding paths (wshrpc, the configuration, the agent hooks) are called, but the vulnerable code is not
  compiled into any build. The scan of the pushed head on go1.26.12 (both graphs, every cross target, native CGO)
  holds its OSV record and reports no finding for it. Reassess it when the toolchain moves to the 1.27 line: then pin
  1.27.5 or later.

## Resolved by upgrade

- Go stdlib 1.26.11 and golang.org/x/net v0.62.0; [GO-2026-7037](https://pkg.go.dev/vuln/GO-2026-7037),
  [GO-2026-7039](https://pkg.go.dev/vuln/GO-2026-7039), [GO-2026-7049](https://pkg.go.dev/vuln/GO-2026-7049),
  [GO-2026-7051](https://pkg.go.dev/vuln/GO-2026-7051), [GO-2026-7052](https://pkg.go.dev/vuln/GO-2026-7052) (#2958,
  2026-12-14). Both Go modules pin Go 1.26.12 and the root module moves x/net to v0.64.0, which brings x/crypto to the
  tagged v0.60.0 past GO-2026-5932 (the entry below); the SSH qualification is in `UPGRADES.md`.
- golang.org/x/crypto v0.58.0; [GO-2026-5932](https://pkg.go.dev/vuln/GO-2026-5932) (#2122, 2026-11-09). The root
  module moves to the fixed `v0.58.1-0.20261009181718-2f1f834330b2`, v0.58.0 with OpenPGP carved out into its own
  module (`UPGRADES.md`). The application never imported OpenPGP: the module-level review of #810 and #1797 held
  until this bump, and its dated disposition is removed. Move to the first tagged x/crypto release past it.
- postcss-selector-parser 6.1.4; [GHSA-rj75-hqrm-r3gf](https://github.com/advisories/GHSA-rj75-hqrm-r3gf) (#1170,
  2026-10-26). The advisory record changed on 2026-10-26, so its dated review (removed here) no longer matched the finding's
  scope and the scan blocked every pull request. Docusaurus 3.10.2 pins the cssnano 6 chain (postcss-calc, postcss-merge-rules,
  postcss-minify-selectors, postcss-unique-selectors, postcss-discard-unused, stylehacks), which asks for `^6`. The root
  `package.json` now overrides `postcss-selector-parser` to the fixed 7.1.6, the version every other docs consumer
  already used, so the lockfile holds a single 7.1.6 copy. The Docusaurus cssnano preset still minifies selectors,
  `calc()`, duplicate rules and unused keyframes, and Infima's stylesheet, with the override. Drop the override once
  Docusaurus moves to cssnano 7.
- qs 6.14.2; [GHSA-6pq8-jhm2-2vcw](https://github.com/advisories/GHSA-6pq8-jhm2-2vcw), and the reviewed
  GHSA-q8mj-m7cp-5q26, GHSA-x5fp-wj9c-mxmx, GHSA-4mjr-xmp4-gh2g (#1196, 2026-10-27). The new advisory (fixed in
  6.16.1) had no review and blocked every pull request. The lockfile moves webpack-dev-server's express from 4.22.1 to
  4.22.3, inside its `^4.22.1` range, which asks for `qs ~6.16.0`: the docs graph now holds a single qs 6.16.2 and the
  three dated qs reviews are removed. No override.
- satori 0.1.2; [GHSA-wx4j-mvgx-mqwp](https://github.com/advisories/GHSA-wx4j-mvgx-mqwp) (#1196, 2026-10-27).
  `@waveterm/docusaurus-og` (Wave's fork, fetched by commit) asks for `satori ^0.1.2`; the fix is in 0.33.5. The root
  `package.json` overrides `satori` to 0.33.5, whose default `satori(element, options)` export the plugin calls
  unchanged. Every satori release pins `fflate` 0.7.3 (GHSA-px8p-9vwx-vf98, fixed in 0.7.5), so the same override
  moves satori's fflate to 0.7.5, the copy `@shuding/opentype.js` already used. The docs build still generates the
  Open Graph images under `build/preview-images/`. Drop the override once the plugin asks for a fixed satori.
- follow-redirects 1.16.1; [GHSA-mrwp-f3q8-3g9p](https://github.com/advisories/GHSA-mrwp-f3q8-3g9p), and joi 17.13.8;
  [GHSA-4528-x5fx-h6hg](https://github.com/advisories/GHSA-4528-x5fx-h6hg) (#1621, 2026-10-31). Both docs-only. The
  lockfile moves follow-redirects to 1.16.2 (inside http-proxy's `^1.0.0`) and joi to 17.13.9 (inside the Docusaurus
  `^17.9.2` ranges). No override.
- minimatch 9.0.9 (under @electron/universal, @npmcli/map-workspaces and glob), 10.2.4 (root, for
  @typescript-eslint/typescript-estree) and 10.2.6 (under app-builder-lib);
  [GHSA-g3hv-75wg-m249](https://github.com/advisories/GHSA-g3hv-75wg-m249), and glob 10.5.0;
  [GHSA-3g3m-2fjr-6pw4](https://github.com/advisories/GHSA-3g3m-2fjr-6pw4) (#1913, 2026-11-04). The minimatch record
  changed on 2026-11-04: its range went from `<11.0.1` to `>=7.0.0 <11.0.1`, so the #1621 reviews no longer matched
  the findings and the scan blocked every pull request. Neither advisory has a fix on the 9.x or 10.x lines. Two
  range overrides in the root `package.json` move every requested range of those lines to minimatch 11.0.4 and
  glob 14.0.3; `UPGRADES.md` records the qualification. The lockfile now holds one minimatch 11.0.4 and one glob
  14.0.3. The 3.x/5.x minimatch copies and the glob 7.2.3 copies are outside both ranges and npm no longer reports
  them, so the fifteen dated reviews of #1621 are removed. Drop the overrides once every consumer asks for fixed
  versions.
- cross-spawn 7.0.6; [GHSA-ghv9-86vm-4v8m](https://github.com/advisories/GHSA-ghv9-86vm-4v8m), and glob 14.0.3;
  [GHSA-qxr8-q827-836c](https://github.com/advisories/GHSA-qxr8-q827-836c) (#2720, 2026-12-01). The lockfile moves
  the single cross-spawn copy (eslint, execa, builder-util, @malept/cross-spawn-promise, all `^7.0.x`) to 7.1.2, the
  latest of the fixed 7.1 line; its changes are confined to the Windows cmd.exe escaping and batch-file detection.
  The glob range override moves from 14.0.3 to 14.0.6, which passes `braceExpandMax` (default 10,000) to the
  Minimatch objects of its ignore patterns. The glob 7.2.3 copies are outside the advisory's `>=13.0.5 <=14.0.5`
  range. `UPGRADES.md` records why minimatch stays on 11.0.4.
- websocket-driver 0.8.0; [GHSA-7487-9gcw-9w8w](https://github.com/advisories/GHSA-7487-9gcw-9w8w) and
  [GHSA-v674-7268-hvqh](https://github.com/advisories/GHSA-v674-7268-hvqh) (#2742, 2026-12-01). Docs-only
  (sockjs under webpack-dev-server, and faye-websocket's `>=0.5.1`). The scoped `sockjs@0.3.24` override moves from
  0.8.0 to the fixed 0.8.1, a patch with the same dependencies; the lockfile holds a single 0.8.1 copy.
- websocket-driver 0.8.1; [GHSA-j7r2-xppq-m353](https://github.com/advisories/GHSA-j7r2-xppq-m353) (#2787,
  2026-12-03). Docs-only, same chain. The fix is in 0.8.2 (`StreamReader.read()` copies what it returns instead of
  slicing the TCP read); the scoped `sockjs@0.3.24` override moves to 0.8.3, the latest patch, which also caps the
  stream reader's buffer at `maxLength`, with the same dependencies. The lockfile holds a single 0.8.3 copy.
- minimatch 11.0.8; [GHSA-3924-r96c-gp9w](https://github.com/advisories/GHSA-3924-r96c-gp9w) (#2830, 2026-12-05).
  Build and lint tooling (app-builder-lib, @electron/universal, typescript-estree, glob 14 and the docs' map-workspaces,
  all through the `minimatch@>=7.0.0 <12.0.0` range override). The override moves from 11.0.8 to the fixed 11.0.10, a
  patch with the same dependencies; the lockfile holds a single hoisted 11.0.10 copy.
- semver 5.7.2, 6.3.1 and 7.7.3; [GHSA-rfgr-cjwv-66j6](https://github.com/advisories/GHSA-rfgr-cjwv-66j6) (#2991,
  2026-12-16). Quadratic parsing of a range that holds a long run of `v` or `=`. Shipped runtime (the direct dependency
  and electron-updater), build, lint and docs tooling. The lockfile moves each copy to the fixed version of its own
  line: 5.7.3 (tiny-async-pool), 6.3.2 (the Babel packages and @electron/get 3) and 7.8.6 (one hoisted copy, which
  sharp now shares). electron-updater and app-builder-lib ask for `~7.7.3`, so two scoped overrides move them;
  `UPGRADES.md` records the qualification.
