// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The GitHub page an address leads to (#3208, FR-CONV-009): a run, a pull request, a commit, a file with its line… Only what
// the address itself says, and nothing is asked of GitHub. A page that is not listed here, or a name that could be drawn as
// something it is not, is no page: the link keeps its text and its address (conversation-links.ts). Pure.

export type GithubKind =
    | "run"
    | "job"
    | "pr"
    | "ticket"
    | "commit"
    | "version"
    | "branch"
    | "compare"
    | "file"
    | "repo";

export type GithubPage = {
    kind: GithubKind;
    // The repository, as the address writes it: acme/shop.
    repo: string;
    // A number, a short commit, a tag, the two sides of a comparison, a file's name with its line.
    name: string;
};

// The exact site: no sub-domain, no port, no http, no host written to its root.
const GithubOrigin = "https://github.com";

const OwnerRegex = /^[a-z\d]+(?:-[a-z\d]+)*(?:_[a-z\d]+)?$/i;
const RepoRegex = /^[\w.-]{1,100}$/;

// GitHub's own pages, which are written as an owner and its repository are: /settings/profile, /orgs/acme. Left out: /copilot,
// since no source of the conversation names an agent (agent-neutral.test.ts). Its pages read as a repository of that name.
const GithubOwnPages = new Set(
    (
        "about account advisories apps codespaces collections contact customer-stories dashboard discussions " +
        "enterprise enterprises events explore features home issues join login logout marketplace mobile models new " +
        "newsroom notifications open-source organizations orgs partners premium-support pricing projects pulls readme " +
        "resources search security sessions settings signup site solutions sponsors stars team topics trending " +
        "user-attachments users watching why-github"
    ).split(" ")
);

// What a name may hold to be drawn: plain letters, accented ones included, digits and signs. Any other character may be drawn
// as nothing, over another one, in the other direction or as its twin of another script. Not these signs either: % is an
// encoding in an encoding, a slash or a backslash cuts a folder, and ":42", "#L42" or "?" would read as the address's own.
// Left out of the accented letters: an i without its dot and a small k (\u0131, \u0138).
const NameRegex = /^[\x20-\x7e\u00c0-\u00d6\u00d8-\u00f6\u00f8-\u0130\u0132-\u0137\u0139-\u017f]+$/;
const MisreadRegex = /[%/\\:?#]|^ | $| {2}/;

function nameOf(segment: string): string {
    let name: string;
    try {
        name = decodeURIComponent(segment);
    } catch {
        return null;
    }
    return NameRegex.test(name) && !MisreadRegex.test(name) && name.normalize("NFKC") === name ? name : null;
}

// The folders and the name of a path; null as soon as one of them cannot be drawn.
function namesOf(path: string): string[] {
    const names = path.split("/").map(nameOf);
    return names.includes(null) ? null : names;
}

// A branch, a tag or a folder, as the address writes it.
function refOf(path: string): string {
    const ref = namesOf(path)?.join("/");
    return ref == null || ref.includes(" ") ? null : ref;
}

const Arrow = " → ";

function rangeOf(path: string): string {
    const range = refOf(path);
    const cut = range?.includes("...") ? "..." : "..";
    const sides = range?.split(cut) ?? [];
    const told =
        sides.length === 2 && sides.every((side) => side !== "" && !side.includes("..") && !/^\.|\.$/.test(side));
    return told ? sides.join(Arrow) : null;
}

const LinesRegex = /^#L(\d{1,7})(?:C\d{1,7})?(?:-L(\d{1,7})(?:C\d{1,7})?)?$/;

function fileOf(path: string, hash: string): string {
    const names = namesOf(path);
    const lines = LinesRegex.exec(hash);
    // A branch, then at least the file's own name.
    if (names == null || names.length < 2 || (hash !== "" && lines == null)) {
        return null;
    }
    const [, from, to] = lines ?? [];
    const at = from == null ? "" : to == null || to === from ? `:${from}` : `:${from}-${to}`;
    return names[names.length - 1] + at;
}

function kindAndName(path: string, url: URL): [GithubKind, string] {
    const run = /^actions\/runs\/(\d{1,20})(?:\/attempts\/\d{1,9}|\/job\/(\d{1,20}))?$/.exec(path);
    if (run != null) {
        // The pull request the run was opened from: the same page.
        const same = url.hash === "" && /^(\?pr=\d{1,9})?$/.test(url.search);
        return same ? (run[2] == null ? ["run", run[1]] : ["job", run[2]]) : null;
    }
    const slash = path.indexOf("/");
    const tab = path.slice(0, slash);
    const rest = path.slice(slash + 1);
    if (url.search !== "" || slash < 0 || (url.hash !== "" && tab !== "blob")) {
        return null;
    }
    switch (tab) {
        case "pull":
            return /^[1-9]\d{0,8}$/.test(rest) ? ["pr", rest] : null;
        case "issues":
            return /^[1-9]\d{0,8}$/.test(rest) ? ["ticket", rest] : null;
        case "commit":
            return /^[\da-f]{7,40}$/i.test(rest) ? ["commit", rest.slice(0, 7).toLowerCase()] : null;
        case "releases":
            return rest.startsWith("tag/") ? ["version", refOf(rest.slice(4))] : null;
        case "tree":
            return ["branch", refOf(rest)];
        case "compare":
            return ["compare", rangeOf(rest)];
        case "blob":
            return ["file", fileOf(rest, url.hash)];
    }
    return null;
}

// url: the address that opens, without its user part.
export function githubPageOf(url: URL): GithubPage {
    if (url.origin !== GithubOrigin) {
        return null;
    }
    const [, owner = "", name = "", ...rest] = url.pathname.replace(/\/$/, "").split("/");
    if (!OwnerRegex.test(owner) || !RepoRegex.test(name) || GithubOwnPages.has(owner.toLowerCase())) {
        return null;
    }
    const repo = `${owner}/${name}`;
    if (rest.length === 0) {
        return url.search === "" && url.hash === "" ? { kind: "repo", repo, name: repo } : null;
    }
    const [kind, named] = kindAndName(rest.join("/"), url) ?? [];
    return named == null ? null : { kind, repo, name: named };
}

const MaxName = 34;
const MaxRepo = 30;

// The end says the most: the extension, the line, what tells two branches of a ticket apart.
function withoutMiddle(text: string, max: number): string {
    if (text.length <= max) {
        return text;
    }
    const end = Math.floor(((max - 1) * 3) / 7);
    return `${text.slice(0, max - 1 - end)}…${text.slice(text.length - end)}`;
}

// The name as the mark draws it. Each side of a comparison is shortened on its own, so that it still reads as one.
export function shortName(name: string): string {
    const [base, head] = name.split(Arrow);
    if (name.length <= MaxName || head == null) {
        return withoutMiddle(name, MaxName);
    }
    const room = MaxName - Arrow.length;
    const half = Math.floor(room / 2);
    return [
        withoutMiddle(base, Math.max(half, room - head.length)),
        withoutMiddle(head, Math.max(half, room - base.length)),
    ].join(Arrow);
}

// A repository loses its end and never its owner, who is the one to know before a click.
export function shortRepo(repo: string): string {
    return repo.length <= MaxRepo ? repo : `${repo.slice(0, Math.max(MaxRepo - 1, repo.indexOf("/") + 1))}…`;
}
