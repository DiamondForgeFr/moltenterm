// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// What a link of the agent's text says of itself (FR-CONV-009, #3172). The text of a link is written by the agent, which may
// repeat a hostile page, so it is never believed: everything shown beside it (the site's name, the number of a pull request,
// the warning) is read from the address that opens, as the address parser reads it. A text that names another site, another
// number or another repository than the one that opens is a warning with the real address. When in doubt the answer is the
// address, never a mark. Pure: the project's things come in, the form goes out, and the view only draws it.

import { parse } from "tldts";
import { copyText, isHiddenCodePoint } from "./conversation-copy";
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

// The words of the link around a mark that stands for a part of them.
type Around = { before: string; after: string };

export type LinkForm =
    // Never opened. address: what the link would have been, "" when the text already says it.
    | { form: "text"; address: string }
    | ({ form: "thing"; thing: ProjectThing } & Around)
    | ({ form: "file"; target: FileTarget; name: string; folder: boolean } & Around)
    | ({ form: "page"; url: string; name: string } & Around)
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

const TrailingPunctuationRegex = /[.,;:!?'"»”’)\]}>]+$/;

// The text as it is compared: without the characters nobody sees, and with the letters that only are another drawing of a
// plain one (full-width, the ideographic full stop) read as the address parser reads them.
function comparable(text: string): string {
    return Array.from(text)
        .filter((ch) => !isHiddenCodePoint(ch.codePointAt(0)))
        .join("")
        .normalize("NFKC")
        .replace(/(?<=[\x21-\x7e])\u3002(?=[\x21-\x7e])/g, ".")
        .trim();
}

function isKnownEnding(ending: string): boolean {
    return parse(`a.${ending}`).isIcann === true;
}

function endsAsSite(host: string): boolean {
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
    const { scheme, host, port, path } = named;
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

// The sites a text names, as it writes them.
function sitesIn(text: string): NamedSite[] {
    const found: NamedSite[] = [];
    for (const match of text.matchAll(NameRegex)) {
        const [whole, scheme = "", written, port = "", path = ""] = match;
        // A full stop after a site's name ends a sentence; one before a path or a port is part of the host.
        const host = port === "" && path === "" ? written.replace(/\.$/, "") : written;
        const named = {
            scheme: scheme.toLowerCase(),
            host: host.toLowerCase(),
            port,
            path,
            start: match.index,
            end: match.index + whole.length,
        };
        if (isSite(named, text)) {
            found.push(named);
        }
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

function readable(path: string): string {
    let text = path;
    try {
        text = decodeURIComponent(path);
    } catch {
        // a percent sign that encodes nothing: compared as it is
    }
    return text.normalize("NFKC").replace(/\/$/, "");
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
    const whole = matchPath(named.path, url);
    if (whole !== "other") {
        return whole;
    }
    const trimmed = named.path.replace(TrailingPunctuationRegex, "");
    return trimmed === named.path ? "other" : matchPath(trimmed, url);
}

function namesFileOf(named: NamedSite, url: URL): boolean {
    const ending = named.host.slice(named.host.lastIndexOf(".") + 1);
    return (
        named.scheme === "" &&
        named.port === "" &&
        named.path === "" &&
        FileEndings.has(ending) &&
        pathOf(url).toLowerCase().includes(named.host)
    );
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

function isProjectPage(page: ForgePage, url: URL, project: LinkProject): boolean {
    const home = parseUrl(project?.url);
    return page != null && page.whole && home != null && home.origin === url.origin && repoOf(home) === page.repo;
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
    if (text === "") {
        return { form: "site", url: opens, site: shownAddress(opens) };
    }
    const named = sitesIn(text);
    const matches = named.map((site) => matchSite(site, url));
    if (matches.some((match, i) => match === "other" && !namesFileOf(named[i], url))) {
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
        matches[0] === "same" &&
        named[0].start === 0 &&
        named[0].end === text.length &&
        named[0].host === url.hostname &&
        (named[0].scheme === "" || named[0].scheme === schemeOf(url)) &&
        (url.port === "" || named[0].port === url.port);
    if (isProjectPage(page, url, project)) {
        const around = isAddress ? Whole : numbers.length > 0 ? aroundNumber(label, page) : null;
        if (around != null) {
            const known = project.things.get(page.number);
            const thing: ProjectThing = known ?? { kind: page.kind, number: page.number, url: opens };
            return { form: "thing", thing: { ...thing, url: opens }, ...around };
        }
    }
    if (isLocalHost(url.hostname)) {
        const around = isAddress ? Whole : { before: `${label.trim()} `, after: "" };
        return { form: "page", url: opens, name: localPageName(url), ...around };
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
    const suffixed = /^(.*[./].*?):(\d{1,7})(?::(\d{1,7}))?$/.exec(path);
    if (suffixed != null) {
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
