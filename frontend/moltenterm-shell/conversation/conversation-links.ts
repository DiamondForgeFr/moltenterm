// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// What a link of the agent's text says of itself (FR-CONV-009, #3172). The text of a link is written by the agent, which may
// repeat a hostile page, so it is never believed: everything shown beside it (the site's name, the number of a pull request,
// the warning) is read from the address that opens, as the address parser reads it. A text that names another site, another
// number or another repository than the one that opens is a warning with the real address. When in doubt the answer is the
// address, never a mark. Pure: the project's things come in, the form goes out, and the view only draws it.

import { parse } from "tldts";
import { copyText, isHiddenCodePoint } from "./conversation-copy";
import { type GithubPage, githubPageOf } from "./conversation-github";
import { linkUrl } from "./conversation-model";

export type ThingKind = "pr" | "ticket";

export type ThingState = "open" | "draft" | "ready" | "merged" | "closed";

// A pull request or a ticket of the project, as far as MoltenTerm already knows it. No state: not known.
export type ProjectThing = {
    kind: ThingKind;
    number: number;
    url: string;
    title?: string;
    state?: ThingState;
    // The checks that passed, and the ticket's column on the board, for the tip.
    checks?: number;
    status?: string;
    // When the pull request merged, as GitHub says it.
    mergedat?: string;
    // The Integration panel lists it now, so that is where it opens.
    listed?: boolean;
};

export type LinkProject = {
    // The repository's page: https://github.com/acme/shop.
    url: string;
    // By number: GitHub counts pull requests and issues together.
    things: ReadonlyMap<number, ProjectThing>;
};

export type FileTarget = { path: string; line?: number; col?: number };

// The words of the link around a mark that stands for a part of them, or that follows them.
export type Around = { before: string; after: string };

export type LinkForm =
    // Never opened. address: what the link would have been, "" when the text already says it.
    | { form: "text"; address: string }
    | ({ form: "thing"; thing: ProjectThing } & Around)
    | ({ form: "file"; target: FileTarget; name: string; folder: boolean } & Around)
    | ({ form: "page"; url: string; name: string } & Around)
    // A GitHub page of any repository (#3208). named: the mark says which one.
    | ({ form: "github"; page: GithubPage; url: string; named: boolean } & Around)
    // site: the site that opens, "" when the text is that address.
    | { form: "site"; url: string; site: string }
    // The text says another place than the one that opens.
    | { form: "warning"; url: string; address: string };

const BidiRegex = /[\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/;

// A text longer than this is not read (a crafted one could cost the window seconds): its real address shows.
const MaxLabelLength = 2000;

// Names that are both a file's ending and a site's: README.md, main.rs.
const FileEndings = new Set(["md", "rs", "py", "sh", "pl", "cc", "zip", "ps", "ml", "so", "app", "mov"]);

const NameRegex =
    /(?:([a-z][a-z0-9+.-]{0,20}):\/\/)?(\[[0-9a-f:.]{2,45}\]|[\p{L}\p{N}\p{M}_-]+(?:\.[\p{L}\p{N}\p{M}_-]+)*\.?)(?::(\d{1,5}))?([/?#\\]\S*)?/giu;

const DotSegmentRegex = /[/\\](?:\.|%2e){1,2}(?=[/\\?#]|$)/i;

const Punctuation = ".,;:!?'\"»”’)]}>";

// Read back from the end, a character at a time: a pattern that ends on $ tries again from every character of a long run.
function withoutPunctuation(text: string): string {
    let end = text.length;
    while (end > 0 && Punctuation.includes(text[end - 1])) {
        end--;
    }
    return text.slice(0, end);
}

// Drawn as a full stop, whatever the script they come from. The text's and the address's are read the same way.
const DotRegex =
    /(?<=[\x21-\x7e])[\u00b7\u06d4\u0701\u0702\u1427\u16eb\u2022\u2027\u2219\u22c5\u2e30\u2e31\u2e33\u3002\u30fb\ua4f8\ua78f](?=[\p{L}\p{N}])/gu;

// What draws nothing, by its Unicode property: a list of them always lacks one.
const UnseenRegex = /[\p{Default_Ignorable_Code_Point}\p{Cf}]|(?![\t-\r])\p{Cc}/gu;

// The marks left once each letter is composed with its own: they are drawn over a letter, or not at all.
function withoutMarks(text: string): string {
    return text.normalize("NFKC").replace(/\p{M}/gu, "").replace(DotRegex, ".");
}

// The text as it is compared: without the characters nobody sees, and with the letters that only are another drawing of a
// plain one (full-width, the ideographic full stop) read as the address parser reads them.
function comparable(text: string): string {
    return withoutMarks(text.replace(UnseenRegex, "")).trim();
}

function isKnownEnding(ending: string): boolean {
    return parse(`a.${ending}`).isIcann === true;
}

// "github.com." is github.com, written to its root.
function withoutRoot(host: string): string {
    return host.replace(/\.$/, "");
}

function endsAsSite(name: string): boolean {
    const host = withoutRoot(name);
    const ending = host.slice(host.lastIndexOf(".") + 1).toLowerCase();
    if (/^\d+$/.test(ending)) {
        return false;
    }
    if (ending.startsWith("xn--") || isKnownEnding(ending)) {
        return true;
    }
    if (/^[\x21-\x7e]+$/.test(ending)) {
        return false;
    }
    // A look-alike ending: "com" with an accent, or with a letter of another script.
    const bare = ending.normalize("NFD").replace(/\p{M}/gu, "");
    if (/^[a-z]+$/.test(bare)) {
        return isKnownEnding(bare);
    }
    return /[a-z]/i.test(host) && /[^\p{Script=Latin}\p{M}\p{N}_-]/u.test(ending);
}

type NamedSite = { scheme: string; host: string; port: string; path: string; start: number; end: number };

function isSite(named: NamedSite, text: string): boolean {
    const { scheme, port, path } = named;
    const host = withoutRoot(named.host);
    if (scheme !== "" || /^\d{1,3}(\.\d{1,3}){3}$/.test(host)) {
        return true;
    }
    if (host.startsWith("[")) {
        return host.split(":").length > 2;
    }
    if (host === "localhost") {
        return port !== "" || path !== "" || host.length === text.length;
    }
    return host.includes(".") && (host.startsWith("www.") || host.endsWith(".localhost") || endsAsSite(host));
}

// "github.com-login" and "github.com_" read as github.com: no site's ending holds a dash or an underscore.
function withoutTail(name: string): string {
    const dot = name.lastIndexOf(".");
    const ending = name.slice(dot + 1);
    const cut = ending.search(/[-_]/);
    return dot < 0 || cut <= 0 || /^(xn--|\d+[-_])/i.test(ending) ? name : name.slice(0, dot + 1 + cut);
}

// The next site a text names from a place on, its end being the end of its name; null when there is none. The only reading of
// a site there is. What follows a name that is no site is read too: nothing is passed over here.
function nextSite(text: string, from: number): NamedSite {
    const names = new RegExp(NameRegex);
    names.lastIndex = from;
    for (let match = names.exec(text); match != null; match = names.exec(text)) {
        const [whole, scheme = "", written] = match;
        const name = scheme === "" ? withoutTail(written) : written;
        const port = name === written ? (match[3] ?? "") : "";
        const path = name === written ? (match[4] ?? "") : "";
        const start = match.index;
        const nameEnd = start + whole.indexOf(written, scheme === "" ? 0 : scheme.length + 3) + name.length;
        // A full stop after a site's name ends a sentence; one before a path or a port is part of the host.
        const host = port === "" && path === "" ? withoutRoot(name) : name;
        const named = { scheme: scheme.toLowerCase(), host: host.toLowerCase(), port, path, start, end: nameEnd };
        if (isSite(named, text)) {
            return named;
        }
        names.lastIndex = nameEnd;
    }
    return null;
}

// The sites a text names, all of them the one that opens; null when it names another one. The only words passed over are the
// ones checked against the address.
function sitesIn(text: string, url: URL): NamedSite[] {
    const found: NamedSite[] = [];
    let from = 0;
    for (let named = nextSite(text, from); named != null; named = nextSite(text, from)) {
        from = named.end;
        if (namesFileOf(text, named, url)) {
            continue;
        }
        const checked = checkedSite(named, url);
        if (checked == null) {
            return null;
        }
        from = named.end + (named.port === "" ? 0 : named.port.length + 1) + checked.path.length;
        found.push({ ...checked, end: from });
    }
    return found;
}

function withoutWww(host: string): string {
    return /^www\.[^.]+\./.test(host) ? host.slice(4) : host;
}

function defaultPort(scheme: string): string {
    return scheme === "http" ? "80" : scheme === "https" ? "443" : "";
}

function schemeOf(url: URL): string {
    return url.protocol.slice(0, -1);
}

// An encoded character that would mean something bare stays encoded: "to=alice%26n=1" is not "to=alice&n=1".
const EncodedMeaningRegex = /%(2[3-6bcf]|3[abdf]|40)/gi;

function readable(path: string): string {
    let text = path;
    try {
        text = decodeURIComponent(path.replace(EncodedMeaningRegex, (_, hex) => `%25${hex.toUpperCase()}`));
    } catch {
        // a percent sign that encodes nothing: compared as it is
    }
    // A full-width "&" would become a plain one below.
    const kept = text.replace(/\P{ASCII}/gu, (ch) =>
        /[;/?:@&=+$,#%]/.test(ch.normalize("NFKC")) ? encodeURIComponent(ch) : ch
    );
    return withoutMarks(kept).replace(/\/$/, "");
}

function pathOf(url: URL): string {
    return readable(url.pathname + url.search + url.hash);
}

type PathMatch = "same" | "start" | "other";

function matchPath(written: string, url: URL): PathMatch {
    // "acme/../evil" reads as acme's and opens evil's.
    if (DotSegmentRegex.test(written)) {
        return "other";
    }
    const opens = pathOf(url);
    const cut = written.endsWith("...");
    let says: string;
    try {
        says = pathOf(new URL(url.origin + (cut ? written.slice(0, -3) : written)));
    } catch {
        return "other";
    }
    if (says === opens) {
        return "same";
    }
    if (!opens.startsWith(says)) {
        return "other";
    }
    return says === "" || cut || /[/?#&]/.test(opens[says.length]) ? "start" : "other";
}

function matchSite(named: NamedSite, url: URL): PathMatch {
    const opensScheme = schemeOf(url);
    // A text that says http and opens https is no worse than it says; the other way round, it promised https.
    if (named.scheme !== "" && named.scheme !== opensScheme && !(named.scheme === "http" && opensScheme === "https")) {
        return "other";
    }
    if (withoutWww(named.host) !== withoutWww(url.hostname)) {
        return "other";
    }
    if (named.scheme !== "" || named.port !== "") {
        const scheme = named.scheme || opensScheme;
        if ((named.port === defaultPort(scheme) ? "" : named.port) !== url.port) {
            return "other";
        }
    }
    return matchPath(named.path, url);
}

// The site as far as the address that opens says the same, without the punctuation of the sentence; null when it does not.
function checkedSite(named: NamedSite, url: URL): NamedSite {
    if (matchSite(named, url) !== "other") {
        return named;
    }
    const trimmed = { ...named, path: withoutPunctuation(named.path) };
    return trimmed.path === named.path || matchSite(trimmed, url) === "other" ? null : trimmed;
}

const WordStartRegex = /[\s([{<"'`«“‘]/;

function isForge(url: URL): boolean {
    return url.protocol === "https:" && Forges.has(url.host);
}

// On a forge a bare name is enough, but for the endings that are more often a site's or an app's: notion.so, cash.app.
function isForgeFile(host: string): boolean {
    const ending = host.slice(host.lastIndexOf(".") + 1);
    return FileEndings.has(ending) && ending !== "so" && ending !== "app";
}

// A name with an ending that is a site's too (notion.so, main.rs) is a file only when the text writes a folder before it, or
// on a forge the line the address points at, and the address is that file's.
function namesFileOf(text: string, named: NamedSite, url: URL): boolean {
    const ending = named.host.slice(named.host.lastIndexOf(".") + 1);
    const anchor = withoutPunctuation(named.path);
    if (named.scheme !== "" || !FileEndings.has(ending) || (anchor !== "" && anchor !== url.hash)) {
        return false;
    }
    let from = named.start;
    while (from > 0 && !WordStartRegex.test(text[from - 1])) {
        from--;
    }
    const folder = /^\.?\/?((?:[\p{L}\p{N}_.-]+\/)*)$/u.exec(text.slice(from, named.start))?.[1];
    if (folder == null) {
        return false;
    }
    const line = /^#L(\d+)/.exec(url.hash)?.[1];
    // "notion.so:443" is how a site is written, whatever line the address points at.
    const hasLine = named.port !== "" && named.port === line && !["80", "443"].includes(named.port);
    if (named.port !== "" && !hasLine) {
        return false;
    }
    if (folder === "" && !(hasLine && isForge(url) && isForgeFile(named.host))) {
        return false;
    }
    return readable(url.pathname).toLowerCase().endsWith(`/${folder.toLowerCase()}${named.host}`);
}

type NamedNumber = { repo: string; number: number };

const NumberWords = "pull request|merge request|PR|MR|ticket|issue";

function numbersIn(text: string): NamedNumber[] {
    const found: NamedNumber[] = [];
    for (const m of text.matchAll(/([\w.-]{1,100}\/[\w.-]{1,100})?#(\d{1,9})(?![\p{L}\p{N}_])/gu)) {
        found.push({ repo: (m[1] ?? "").toLowerCase(), number: Number(m[2]) });
    }
    const worded = new RegExp(
        `(?<![\\p{L}\\p{N}_])(?:${NumberWords})s?\\s+(?:n°\\s*)?(\\d{1,9})(?![\\p{L}\\p{N}_])`,
        "giu"
    );
    for (const m of text.matchAll(worded)) {
        found.push({ repo: "", number: Number(m[1]) });
    }
    return found;
}

type ForgePage = { repo: string; kind: ThingKind; number: number; whole: boolean };

// The pull request or the ticket an address leads to, on any forge. whole: the page itself, not one of its tabs or comments.
function forgePageOf(url: URL): ForgePage {
    const m = /^\/([^/]+(?:\/[^/]+)+?)\/(?:-\/)?(pulls?|pull-requests|merge_requests|issues)\/(\d{1,9})(\/.*)?$/.exec(
        url.pathname
    );
    if (m == null) {
        return null;
    }
    const rest = (m[4] ?? "").replace(/^\/$/, "");
    return {
        repo: m[1].toLowerCase(),
        kind: m[2] === "issues" ? "ticket" : "pr",
        number: Number(m[3]),
        whole: rest === "" && url.search === "" && url.hash === "",
    };
}

function parseUrl(address: string): URL {
    try {
        return new URL(address);
    } catch {
        return null;
    }
}

function repoOf(url: URL): string {
    return url.pathname.replace(/^\/|\/$/g, "").toLowerCase();
}

function isProjectRepo(repo: string, url: URL, project: LinkProject): boolean {
    const home = parseUrl(project?.url);
    return home != null && home.origin === url.origin && repoOf(home) === repo.toLowerCase();
}

export function shownAddress(url: string): string {
    const parsed = parseUrl(url);
    const short = url.replace(/^https:\/\//, "");
    return parsed != null && parsed.pathname === "/" && parsed.search === "" && parsed.hash === ""
        ? short.replace(/\/$/, "")
        : short;
}

const Forges = new Set(["github.com", "gitlab.com", "bitbucket.org", "codeberg.org"]);

// The site's name. On a forge everybody has pages, so the site is the host with the repository.
function siteOf(url: URL, project: LinkProject): string {
    const parts = url.pathname.split("/").filter((part) => part !== "");
    if (parts.length > 0 && (Forges.has(url.host) || parseUrl(project?.url)?.host === url.host)) {
        return [url.host, ...parts.slice(0, 2)].join("/");
    }
    return url.host;
}

export function isLocalHost(hostname: string): boolean {
    return (
        hostname === "localhost" ||
        hostname.endsWith(".localhost") ||
        /^127(\.\d{1,3}){3}$/.test(hostname) ||
        hostname === "[::1]"
    );
}

function localPageName(url: URL): string {
    if (url.pathname === "/" && url.search === "" && url.hash === "") {
        return url.host;
    }
    return url.pathname + (url.search !== "" || url.hash !== "" ? "…" : "");
}

const Whole: Around = { before: "", after: "" };

// The words of the link without the part the mark stands for; null when that part cannot be told.
function aroundNumber(label: string, page: ForgePage): Around {
    const region = new RegExp(
        `(?<![\\p{L}\\p{N}_#/])(?:(?:${NumberWords})\\s+(?:n°\\s*)?#?|[\\w.-]{1,100}/[\\w.-]{1,100}#|#)${page.number}(?![\\p{L}\\p{N}_])`,
        "iu"
    );
    const m = region.exec(label);
    return m == null ? null : { before: label.slice(0, m.index), after: label.slice(m.index + m[0].length) };
}

function numbersDisagree(numbers: NamedNumber[], page: ForgePage): boolean {
    if (page == null || numbers.length === 0) {
        return false;
    }
    const same = numbers.filter((named) => named.number === page.number);
    return same.length === 0 || same.some((named) => named.repo !== "" && named.repo !== page.repo);
}

// "README.md" or "socketio/socket.io" on a forge: the whole text is the end of the address's path. An agent writes them all
// day, and a warning seen every day is no longer read. Only on a forge itself, whose name shows beside the text, and only
// when the text names no site, but for a last name that is a file's or the repository's.
function endsForgePath(text: string, url: URL): boolean {
    if (
        !isForge(url) ||
        !/^(?:[\p{L}\p{N}_.-]+\/)*[\p{L}\p{N}_.-]+$/u.test(text) ||
        !readable(url.pathname).endsWith(`/${text}`)
    ) {
        return false;
    }
    const named = nextSite(text, 0);
    if (named == null) {
        return true;
    }
    const last = text.slice(text.lastIndexOf("/") + 1);
    const isRepository = /^[\w.-]+\/[\w.-]+$/.test(text) && readable(url.pathname) === `/${text}`;
    return (
        named.start === text.length - last.length &&
        named.host === last.toLowerCase() &&
        !named.host.startsWith("www.") &&
        endsAsSite(named.host) &&
        (isRepository || isForgeFile(named.host))
    );
}

// The text says no more than the page's mark: the repository, the branch, the tag, the commit or the file the address ends
// with. A run's mark does not show its number, so a text that says it stays.
function saysPage(text: string, page: GithubPage, url: URL): boolean {
    if (page == null || page.kind === "run" || page.kind === "job") {
        return false;
    }
    const path = readable(url.pathname);
    if (page.kind === "commit") {
        const sha = /^(?:commit\s+)?([\da-f]{7,40})$/i.exec(text)?.[1];
        return sha != null && path.toLowerCase().includes(`/commit/${sha.toLowerCase()}`);
    }
    // ":42" is said by "total.ts:42" and by "total.ts:42-50", ":4" by neither.
    const bare = text.replace(/:\d+(?:-\d+)?$/, (line) => (`${page.name}-`.includes(`${line}-`) ? "" : line));
    return bare !== "" && path.endsWith(`/${bare}`);
}

// Where the number of a pull request is on its mark, the one of a run is not: a text that says another one is told here. The
// numbers GitHub gives to runs and jobs, which no count, date or line looks like.
function runsDisagree(prose: string, page: GithubPage, url: URL): boolean {
    if (page?.kind !== "run" && page?.kind !== "job") {
        return false;
    }
    const said = prose.match(/(?<![\p{L}\p{N}_])\d{9,11}(?![\p{L}\p{N}_])/gu) ?? [];
    const opens = url.pathname.split("/");
    return said.length > 0 && !said.some((number) => opens.includes(number));
}

// Words that name no repository: beside the open project's mark, which says none, "acme/other" would pass for its own.
const PlainWordsRegex = /^[\p{Script=Latin}\p{N}\s.,;:!?'’"“”«»()&+#_-]*$/u;

function decideAddress(label: string, address: string, project: LinkProject): LinkForm {
    const url = new URL(address);
    // https://github.com@evil.example opens evil.example: a name before the @ is only ever there to be misread.
    const hadUser = url.username !== "" || url.password !== "";
    url.username = "";
    url.password = "";
    const opens = url.href;
    const warning: LinkForm = { form: "warning", url: opens, address: shownAddress(opens) };
    if (hadUser || BidiRegex.test(label) || label.length > MaxLabelLength) {
        return warning;
    }
    const text = comparable(label);
    // Again once normalised, which makes three full stops of an ellipsis.
    if (text.length > MaxLabelLength) {
        return warning;
    }
    if (text === "") {
        return { form: "site", url: opens, site: shownAddress(opens) };
    }
    const named = endsForgePath(text, url) ? [] : sitesIn(text, url);
    if (named == null) {
        return warning;
    }
    let prose = text;
    for (const site of [...named].reverse()) {
        prose = prose.slice(0, site.start) + " " + prose.slice(site.end);
    }
    const numbers = numbersIn(prose);
    const page = forgePageOf(url);
    if (numbersDisagree(numbers, page)) {
        return warning;
    }
    const isAddress =
        named.length === 1 &&
        matchSite(named[0], url) === "same" &&
        named[0].start === 0 &&
        named[0].end === text.length &&
        named[0].host === url.hostname &&
        (named[0].scheme === "" || named[0].scheme === schemeOf(url)) &&
        (url.port === "" || named[0].port === url.port);
    const beside: Around = { before: `${label.trim()} `, after: "" };
    const github = githubPageOf(url);
    if (runsDisagree(prose, github, url)) {
        return warning;
    }
    const says = isAddress || saysPage(label.trim(), github, url);
    const byNumber = page != null && numbers.length > 0;
    const around = says ? Whole : byNumber ? aroundNumber(label, page) : beside;
    const plain = says || PlainWordsRegex.test(prose);
    if (around != null && (plain || byNumber) && page?.whole && isProjectRepo(page.repo, url, project)) {
        const known = project.things.get(page.number);
        const thing: ProjectThing = known ?? { kind: page.kind, number: page.number, url: opens };
        return { form: "thing", thing: { ...thing, url: opens }, ...around };
    }
    if (around != null && github != null) {
        const named = !plain || !isProjectRepo(github.repo, url, project);
        return { form: "github", page: github, url: opens, named, ...around };
    }
    if (isLocalHost(url.hostname)) {
        return { form: "page", url: opens, name: localPageName(url), ...(isAddress ? Whole : beside) };
    }
    return { form: "site", url: opens, site: isAddress ? "" : siteOf(url, project) };
}

const MaxPathLength = 1024;

// The file a link without a scheme names: src/total.ts, ./docs/plan.md#L12, /work/shop/total.ts:42:5. null for anything
// that could be read as another thing: an address with a scheme (file: included), another computer's share, a site
// written without its scheme.
export function fileTargetOf(href: string): FileTarget {
    const raw = (href ?? "").trim();
    if (raw === "" || raw.length > MaxPathLength || /^[#?]|^[/\\]{2}|[\\?]|[\p{Cc}\u2028\u2029]/u.test(raw)) {
        return null;
    }
    const at = raw.indexOf("#");
    const bare = at < 0 ? raw : raw.slice(0, at);
    const hash = at < 0 ? "" : raw.slice(at + 1);
    let path: string;
    try {
        path = decodeURIComponent(bare);
    } catch {
        return null;
    }
    let line: number;
    let col: number;
    const anchored = /^L(\d{1,7})(?:C(\d{1,7}))?(?:-|$)/.exec(hash);
    const suffixed = /^(.*?):(\d{1,7})(?::(\d{1,7}))?$/.exec(path);
    if (suffixed != null && /[./]/.test(suffixed[1])) {
        path = suffixed[1];
        line = Number(suffixed[2]);
        col = suffixed[3] == null ? undefined : Number(suffixed[3]);
    } else if (anchored != null) {
        line = Number(anchored[1]);
        col = anchored[2] == null ? undefined : Number(anchored[2]);
    }
    if (
        /^[/\\]{2}|[\\:\p{Cc}\u2028\u2029]/u.test(path) ||
        Array.from(path).some((ch) => isHiddenCodePoint(ch.codePointAt(0)))
    ) {
        return null;
    }
    const segments = path.split("/").filter((part) => part !== "");
    const last = segments[segments.length - 1] ?? "";
    if (/^\.*$/.test(last) || last === "~") {
        return null;
    }
    const first = segments[0].normalize("NFKC");
    if (!/^[/.~]/.test(path) && first.includes(".") && endsAsSite(first)) {
        const ending = first.slice(first.lastIndexOf(".") + 1).toLowerCase();
        if (path.includes("/") || !FileEndings.has(ending)) {
            return null;
        }
    }
    return { path, line: line || undefined, col: line ? col || undefined : undefined };
}

function decideFile(label: string, target: FileTarget): LinkForm {
    const folder = target.path.endsWith("/");
    const base = target.path
        .split("/")
        .filter((part) => part !== "")
        .pop();
    const at = target.line != null ? `:${target.line}` : "";
    const text = label.trim();
    const says = [base, base + at, target.path, target.path + at, `${target.path}${at}:${target.col}`].includes(text);
    const around = says || text === "" ? Whole : { before: `${text} `, after: "" };
    return { form: "file", target, name: base + at, folder, ...around };
}

// decideLink is the form of a link, from its text, its address as written and what is known of the project.
export function decideLink(label: string, href: string, project?: LinkProject): LinkForm {
    const address = linkUrl(href);
    if (address !== "") {
        return decideAddress(label ?? "", address, project);
    }
    const target = fileTargetOf(href);
    if (target != null) {
        return decideFile(copyText(label).text, target);
    }
    const written = (href ?? "").trim();
    const said = (label ?? "").trim();
    const says = said === written || `mailto:${said}` === written;
    return { form: "text", address: says ? "" : copyText(written).text };
}

// A number the agent wrote in its prose: "#12", "PR #12".
export type BareNumber = { start: number; end: number; number: number; kind?: ThingKind };

const BareNumberRegex = new RegExp(
    `(?<![\\p{L}\\p{N}_/&#.-])(?:(${NumberWords})\\s)?#([1-9]\\d{0,6})(?![\\p{L}\\p{N}_-]|[.,]\\d)`,
    "giu"
);

export function bareNumbersIn(text: string): BareNumber[] {
    const found: BareNumber[] = [];
    if (!text?.includes("#")) {
        return found;
    }
    for (const m of text.matchAll(BareNumberRegex)) {
        // "other/repo #12" and "PR other/repo #12" speak of another repository.
        if (/[\w.-]\/[\w.-]+\s$/.test(text.slice(Math.max(0, m.index - 120), m.index))) {
            continue;
        }
        const word = m[1]?.toLowerCase();
        const kind = word == null ? undefined : word === "ticket" || word === "issue" ? "ticket" : "pr";
        found.push({ start: m.index, end: m.index + m[0].length, number: Number(m[2]), kind });
    }
    return found;
}

// The project's thing a bare number names; null when MoltenTerm does not know it, or knows it as another kind.
export function bareThing(number: number, kind: ThingKind, project: LinkProject): ProjectThing {
    const thing = project?.things.get(number);
    return thing == null || (kind != null && kind !== thing.kind) || linkUrl(thing.url) === "" ? null : thing;
}
