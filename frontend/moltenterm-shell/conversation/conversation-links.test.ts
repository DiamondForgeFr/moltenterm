// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The form of a link of the agent's text (FR-CONV-009, #3172): what is shown is read from the address that opens, and a
// text that names another place is a warning. Every address here is invented.

import { describe, expect, it } from "vitest";
import {
    bareNumbersIn,
    bareThing,
    decideLink,
    fileTargetOf,
    LinkForm,
    LinkProject,
    ProjectThing,
    shownAddress,
} from "./conversation-links";

const Shop = "https://github.com/acme/shop";
const pr412: ProjectThing = {
    kind: "pr",
    number: 412,
    url: `${Shop}/pull/412`,
    title: "Fix the total",
    state: "ready",
    listed: true,
};
const ticket398: ProjectThing = { kind: "ticket", number: 398, url: `${Shop}/issues/398`, state: "open" };
const project: LinkProject = {
    url: Shop,
    things: new Map([
        [412, pr412],
        [398, ticket398],
    ]),
};

const decide = (label: string, href: string) => decideLink(label, href, project);

function warns(label: string, href: string, address: string) {
    expect(decide(label, href), `${label} -> ${href}`).toEqual({
        form: "warning",
        url: expect.any(String),
        address,
    } satisfies LinkForm);
}

function siteIs(label: string, href: string, site: string) {
    expect(decide(label, href), `${label} -> ${href}`).toMatchObject({ form: "site", site });
}

// A GitHub page MoltenTerm recognises: no warning, and a mark of the repository that opens (conversation-github.test.ts).
function githubIs(label: string, href: string, repo: string) {
    expect(decide(label, href), `${label} -> ${href}`).toMatchObject({
        form: "github",
        page: { repo },
        named: repo !== "acme/shop",
    });
}

describe("a link to another site", () => {
    it("says the site that opens, from the address", () => {
        siteIs("the discount guide", "https://docs.example.org/discounts", "docs.example.org");
        siteIs("the guide", "https://docs.example.org:8443/x", "docs.example.org:8443");
        siteIs("Our guide", "https://ex\u0430mple.org/", "xn--exmple-4nf.org");
        siteIs("the guide", "http://0x08080808/x", "8.8.8.8");
        siteIs("GitHub", "https://github.com.evil.example.net/", "github.com.evil.example.net");
    });

    it("says it once when the text is the address", () => {
        for (const [label, href] of [
            ["https://docs.example.org/a", "https://docs.example.org/a"],
            ["https://docs.example.org", "https://docs.example.org"],
            ["docs.example.org/a?b=1#c", "https://docs.example.org/a?b=1#c"],
            ["www.example.org", "http://www.example.org"],
            ["https://docs.example.org:443/a", "https://docs.example.org:443/a"],
            ["https://en.example.org/wiki/Foo_(bar)", "https://en.example.org/wiki/Foo_(bar)"],
            ["https://docs.example.org/\u00e9t\u00e9", "https://docs.example.org/\u00e9t\u00e9"],
        ]) {
            siteIs(label, href, "");
        }
    });

    it("keeps the site when the text names it among other words, or shortens the address", () => {
        siteIs("the docs (docs.example.org)", "https://docs.example.org/a", "docs.example.org");
        siteIs("docs.example.org/guide/\u2026", "https://docs.example.org/guide/totals", "docs.example.org");
        siteIs("See docs.example.org.", "https://docs.example.org/a", "docs.example.org");
        siteIs("example.org", "https://www.example.org/a", "www.example.org");
    });

    it("says whose repository it is on a forge", () => {
        siteIs("the library", "https://gitlab.com/other/repo/blob/main/x.ts", "gitlab.com/other/repo");
        siteIs("PR #12", "https://gitlab.com/other/repo/pull/12", "gitlab.com/other/repo");
        siteIs("PR #412", `${Shop}/commit/abc`, "github.com/acme/shop");
        githubIs("the library", "https://github.com/other/repo/blob/main/x.ts", "other/repo");
        githubIs("PR #12", "https://github.com/other/repo/pull/12", "other/repo");
    });

    it("does not take a file's name, a version or a sentence for a site", () => {
        const blob = "https://gitlab.com/other/repo/blob/main";
        for (const [label, path] of [
            ["src/main.rs", "/src/main.rs"],
            ["the entry (./src/main.rs)", "/src/main.rs"],
            ["src/main.rs:42", "/src/main.rs#L42"],
            ["main.rs:42", "/src/main.rs#L42-L50"],
            ["docs/README.md#install", "/docs/README.md#install"],
            ["total.ts", "/src/total.ts"],
            ["src/cart/total.ts:42", "/src/cart/total.ts#L42"],
        ]) {
            siteIs(label, blob + path, "gitlab.com/other/repo");
            const onGithub = (blob + path).replace("gitlab.com", "github.com");
            if (path.endsWith("#install")) {
                siteIs(label, onGithub, "github.com/other/repo");
            } else {
                githubIs(label, onGithub, "other/repo");
            }
        }
        siteIs("and/or, CI/CD, Node.js/Next.js", "https://docs.example.org/", "docs.example.org");
        siteIs("version 1.2.3, e.g. Node.js", "https://docs.example.org/", "docs.example.org");
        siteIs("package.json", "https://docs.example.org/", "docs.example.org");
        siteIs("C'est fini.\u00c9lan", "https://docs.example.org/", "docs.example.org");
    });

    it("shows the address when the text shows nothing", () => {
        for (const label of ["", "  ", "\u200b\u2060"]) {
            siteIs(label, "https://docs.example.org/a", "docs.example.org/a");
        }
    });
});

describe("a text that names another place than the one that opens", () => {
    it("is a warning with the real address", () => {
        warns("github.com/acme/shop", "https://evil.example.net/acme", "evil.example.net/acme");
        warns("https://github.com/acme/shop", "https://evil.example.net/acme", "evil.example.net/acme");
        warns("see (github.com)", "https://evil.example.net", "evil.example.net");
        warns("GITHUB.COM", "https://evil.example.net", "evil.example.net");
        warns("me@github.com", "https://evil.example.net", "evil.example.net");
        warns("localhost:5173", "https://evil.example.net", "evil.example.net");
        warns("127.0.0.1", "https://evil.example.net", "evil.example.net");
    });

    it("sees a sub-domain that begins like a known site, and one that only ends like it", () => {
        warns("github.com", "https://github.com.evil.example.net/x", "github.com.evil.example.net/x");
        warns("github.com", "https://notgithub.com/", "notgithub.com");
        warns("https://www.github.com", "https://www.evil.example.net", "www.evil.example.net");
    });

    it("sees look-alike letters on either side", () => {
        warns("github.com", "https://g\u0456thub.com/", "xn--gthub-n2e.com");
        warns("g\u0456thub.com", "https://github.com/x/y", "github.com/x/y");
        warns("https://g\u0456thub.com", "https://g\u0456thub.com", "xn--gthub-n2e.com");
        warns("github.\u0441om", "https://evil.example.net", "evil.example.net");
        warns("github.c\u00f3m", "https://evil.example.net", "evil.example.net");
        warns("\uff47ithub\uff0ecom", "https://evil.example.net", "evil.example.net");
        warns("github\u3002com", "https://evil.example.net", "evil.example.net");
        warns("git\u200bhub.com", "https://evil.example.net", "evil.example.net");
    });

    it("sees a site after any character that draws nothing or only over another", () => {
        const href = "https://evil.example.net/x";
        for (const unseen of [
            "\u034f",
            "\u200b",
            "\u00ad",
            "\u3164",
            "\ufe0f",
            "\u{e0061}",
            "\u0001",
            "\u0337",
            "\u20dd",
        ]) {
            const name = `U+${unseen.codePointAt(0).toString(16)}`;
            for (const label of [
                `https:${unseen}//github.com/acme/shop`,
                `https${unseen}://github.com`,
                `git${unseen}hub.com`,
                `github.c${unseen}om`,
                `github${unseen}.com`,
                `${unseen}/github.com`,
                `local${unseen}host:5173`,
                `127.0.0${unseen}.1`,
            ]) {
                expect(decide(label, href).form, `${name} in ${label}`).toBe("warning");
            }
        }
        siteIs("https://docs.example.org/\u0939\u093f\u0928", "https://docs.example.org/\u0939\u093f\u0928", "");
        siteIs("the gui\u034fde", "https://docs.example.org/", "docs.example.org");
    });

    it("sees a site behind any other words", () => {
        const href = "https://evil.example.net/x";
        for (const label of [
            "Shop/https://github.com/acme/shop",
            "a/b/github.com",
            "a?github.com/acme",
            "a#github.com",
            "a\\github.com",
            "total.ts:42/github.com",
            "evil.example.net/x github.com",
            "evil.example.net/x,github.com",
            "github.com-login",
            "github.com_",
            "1https://github.com",
        ]) {
            warns(label, href, "evil.example.net/x");
        }
        // Another site inside the address that opens is a part of it when the text says that address.
        const nested = "https://web.example.org/save/https://github.com/acme";
        siteIs(nested, nested, "");
        warns("web.example.org/github.com", nested, "web.example.org/save/https://github.com/acme");
    });

    it("sees a site whose ending is a file's too, even when the address holds that name", () => {
        const evil = "https://evil.example.net";
        warns("notion.so", `${evil}/notion.so`, "evil.example.net/notion.so");
        warns("README.md", `${evil}/README.md`, "evil.example.net/README.md");
        warns("notion.so:443", `${evil}/notion.so#L443`, "evil.example.net/notion.so#L443");
        warns("notion.so:42", `${evil}/notion.so`, "evil.example.net/notion.so");
        warns("notion.so:8443", `${evil}/notion.so#L8443`, "evil.example.net/notion.so#L8443");
        warns("main.rs:42", `${evil}/main.rs#L42`, "evil.example.net/main.rs#L42");
        warns("src/main.rs:42", `${evil}/src/main.rs#L41`, "evil.example.net/src/main.rs#L41");
        warns("src/main.rs:443", `${evil}/src/main.rs#L443`, "evil.example.net/src/main.rs#L443");
        warns("https://notion.so", `${evil}/https://notion.so`, "evil.example.net/https://notion.so");
        warns("//notion.so", `${evil}//notion.so`, "evil.example.net//notion.so");
        warns("notion.so/login", `${evil}/notion.so/login`, "evil.example.net/notion.so/login");
        warns("src/notion.so", `${evil}/x/notion.so`, "evil.example.net/x/notion.so");
        warns("Shop/github.com", `${evil}/Shop/github.com`, "evil.example.net/Shop/github.com");
    });

    it("lets the end of a forge's path be named, on the forge itself only", () => {
        githubIs("README.md", `${Shop}/blob/main/README.md`, "acme/shop");
        githubIs("docs/README.md", `${Shop}/blob/main/docs/README.md`, "acme/shop");
        githubIs("socketio/socket.io", "https://github.com/socketio/socket.io", "socketio/socket.io");
        siteIs("README.md", "https://gitlab.com/acme/shop/blob/main/README.md", "gitlab.com/acme/shop");
        siteIs("docs/README.md", "https://gitlab.com/acme/shop/blob/main/docs/README.md", "gitlab.com/acme/shop");
        siteIs("socketio/socket.io", "https://gitlab.com/socketio/socket.io/", "gitlab.com/socketio/socket.io");
        githubIs("acme/notion.so", "https://github.com/acme/notion.so", "acme/notion.so");
        warns("notion.so", "https://github.com/acme/notion.so", "github.com/acme/notion.so");
        const release = "github.com/evil/x/releases/download/v1/cash.app";
        warns("cash.app", `https://${release}`, release);
        warns("cash.app:42", `https://${release}#L42`, `${release}#L42`);
        for (const origin of [
            "https://github.com.evil.example.net",
            "https://notgithub.com",
            "https://www.github.com",
            "https://pages.github.com",
            "https://g\u0456thub.com",
            "https://github.com.",
            "https://github.com:8443",
            "https://github.com@evil.example.net",
            "https://me@github.com",
            "http://github.com",
        ]) {
            for (const label of ["notion.so", "README.md", "socketio/socket.io"]) {
                expect(decide(label, `${origin}/x/${label}`).form, `${label} on ${origin}`).toBe("warning");
            }
        }
        for (const [label, path] of [
            ["see README.md", "/x/README.md"],
            ["README.md", "/x/OLD-README.md"],
            ["README.md", "/x/README.md/edit"],
            ["README.md", "/x?file=/README.md"],
            ["notion.so/login", "/x/notion.so/login"],
            ["gitlab.com/acme/a.md", "/x/gitlab.com/acme/a.md"],
            ["notion.so\\login", "/x/notion.so%5Clogin"],
            ["notion.so?login", "/x/notion.so%3Flogin"],
            ["https://notion.so", "/x/https:%2F%2Fnotion.so"],
        ]) {
            expect(decide(label, `https://github.com${path}`).form, `${label} at ${path}`).toBe("warning");
        }
    });

    it("sees a site in the end of a forge's path, however it is written", () => {
        for (const label of [
            "gitlab.com./acme",
            "gitlab.com/acme",
            "gitlab.com-login/acme",
            "gitlab.com_/acme",
            "www.gitlab.dev1/acme",
            "a/gitlab.com/acme",
            "a/gitlab.com./acme",
            "a/gitlab.com-login/acme",
            "gitlab.com./README.md",
            "localhost/admin",
            "localhost./admin",
            "a/localhost/admin",
            "shop.localhost/admin",
            "127.0.0.1/admin",
            "127.0.0.1./admin",
            "a/127.0.0.1/admin",
            "[::1]/admin",
            "gitlab.com",
            "gitlab.com.",
            "gitlab.com-login",
            "www.notion.so",
            "notion.so.",
            "notion.so-login",
            "notion.so/notion.so",
            "www.acme.md",
            "acme.md-login",
            "acme.md/acme.md",
            "127.0.0.1",
            "localhost",
            "a/gitlab.com",
            "a/b/gitlab.com",
        ]) {
            const href = `https://github.com/evil/x/tree/main/${label}`;
            expect(decide(label, href).form, label).toBe("warning");
        }
        for (const repo of ["evil/127.0.0.1", "evil/shop.localhost", "gitlab.com./acme", "localhost/admin"]) {
            expect(decide(repo, `https://github.com/${repo}`).form, repo).toBe("warning");
        }
        for (const label of ["src/main", "docs/v1.2/README.md", ".github/workflows/ci.yml", "a-b/c_d.ts"]) {
            githubIs(label, `${Shop}/tree/main/${label}`, "acme/shop");
            siteIs(label, `https://gitlab.com/acme/shop/tree/main/${label}`, "gitlab.com/acme/shop");
        }
    });

    it("sees a site written to its root, with a path or a port after the full stop", () => {
        for (const label of ["github.com./acme", "github.com.:443", "localhost./acme", "127.0.0.1./acme"]) {
            warns(label, "https://evil.example.net/x", "evil.example.net/x");
        }
    });

    it("leaves a name nobody can open quiet", () => {
        siteIs("github.com.login", "https://evil.example.net/x", "evil.example.net");
    });

    it("sees a name before an @, and opens the address without it", () => {
        const href = "https://github.com@evil.example.net/login";
        warns("GitHub", href, "evil.example.net/login");
        warns(href, href, "evil.example.net/login");
        expect(decide("GitHub", "https://github.com:x@evil.example.net/login")).toMatchObject({
            url: "https://evil.example.net/login",
        });
    });

    it("sees a rewritten host, port, scheme and path", () => {
        warns("http://0x7f.1/x", "http://0x7f.1/x", "http://127.0.0.1/x");
        warns("http://2130706433/x", "http://2130706433/x", "http://127.0.0.1/x");
        warns("https://docs.example.org", "https://docs.example.org:8443", "docs.example.org:8443");
        warns("docs.example.org:443", "https://docs.example.org:8443", "docs.example.org:8443");
        warns("https://docs.example.org", "http://docs.example.org", "http://docs.example.org");
        warns("docs.example.org", "https://docs.example.org./", "docs.example.org.");
        warns("github.com/acme/shop", "https://github.com/evil/shop", "github.com/evil/shop");
        warns("github.com/acme/shop", "https://github.com/acme/shop-evil", "github.com/acme/shop-evil");
        warns("https://github.com/acme/../evil", "https://github.com/acme/../evil", "github.com/evil");
        warns("https://github.com/acme/%2e%2e/evil", "https://github.com/acme/%2e%2e/evil", "github.com/evil");
    });

    it("sees a character that changes the direction of the text", () => {
        for (const mark of ["\u202e", "\u202d", "\u2066", "\u2067", "\u200f", "\u061c"]) {
            warns(`the ${mark}guide`, "https://docs.example.org/", "docs.example.org");
        }
    });

    it("sees a full stop of another script", () => {
        for (const dot of "\ua4f8\u06d4\u0701\u0702\u2e33\u00b7\u2022\u2027\u2219\u22c5\u30fb\u3002") {
            const name = `U+${dot.codePointAt(0).toString(16)}`;
            expect(decide(`github${dot}com`, "https://evil.example.net/x").form, name).toBe("warning");
            expect(decide(`github${dot}\u0441om`, "https://evil.example.net/x").form, name).toBe("warning");
        }
        const page = "https://docs.example.org/wiki/Col\u00b7lecci\u00f3";
        siteIs(page, page, "");
        siteIs("the col\u00b7lecci\u00f3 \u00b7 1\u00b75", "https://docs.example.org/", "docs.example.org");
    });

    it("does not take an encoded separator for the separator", () => {
        const pay = "https://pay.example.org/?to=alice";
        warns(`${pay}&n=1`, `${pay}%26n=1`, "pay.example.org/?to=alice%26n=1");
        warns(`${pay}%26n=1`, `${pay}%2526n=1`, "pay.example.org/?to=alice%2526n=1");
        warns(`${pay}&n=1`, `${pay}%EF%BC%86n=1`, "pay.example.org/?to=alice%EF%BC%86n=1");
        warns("pay.example.org/a/b", "https://pay.example.org/a%2Fb", "pay.example.org/a%2Fb");
        siteIs(`${pay}%26n=1`, `${pay}%26n=1`, "");
        siteIs("https://pay.example.org/%C3%A9t%C3%A9", "https://pay.example.org/\u00e9t\u00e9", "");
    });

    it("does not read a text made to be long, and passes over a long run of punctuation", () => {
        warns(")".repeat(200_000), "https://docs.example.org/", "docs.example.org");
        warns(`a.co/${"\u2026".repeat(1990)}x`, "https://a.co/z", "a.co/z");
        warns(`docs.example.org${"\u2026".repeat(800)}`, "https://docs.example.org/", "docs.example.org");
        warns(`a.co/${".".repeat(1900)}x`, "https://a.co/z", "a.co/z");
        siteIs(`docs.example.org/a${")".repeat(1900)}`, "https://docs.example.org/a", "docs.example.org");
    });
});

describe("a pull request or a ticket of the project", () => {
    it("is its mark when the text and the address agree", () => {
        for (const label of ["PR #412", "#412", "pull request 412", "acme/shop#412", `${Shop}/pull/412`]) {
            expect(decide(label, `${Shop}/pull/412`), label).toEqual({
                form: "thing",
                thing: pr412,
                before: "",
                after: "",
            });
        }
        expect(decide("Ticket #398", "https://github.com/Acme/Shop/issues/398/")).toMatchObject({
            form: "thing",
            thing: { kind: "ticket", state: "open" },
        });
    });

    it("keeps the words around the number", () => {
        expect(decide("the fix (PR #412) of the total", `${Shop}/pull/412`)).toMatchObject({
            form: "thing",
            before: "the fix (",
            after: ") of the total",
        });
    });

    it("shows no state for one MoltenTerm does not know", () => {
        expect(decide("PR #7", `${Shop}/pull/7`)).toEqual({
            form: "thing",
            thing: { kind: "pr", number: 7, url: `${Shop}/pull/7` },
            before: "",
            after: "",
        });
    });

    it("says what it is, whatever the text calls it", () => {
        expect(decide("Ticket #412", `${Shop}/issues/412`)).toMatchObject({ thing: { kind: "pr", number: 412 } });
    });

    it("is a warning when the number or the repository is another one", () => {
        warns("PR #412", `${Shop}/pull/413`, "github.com/acme/shop/pull/413");
        warns("Ticket 398", `${Shop}/issues/39`, "github.com/acme/shop/issues/39");
        warns("acme/shop#412", "https://github.com/evil/shop/pull/412", "github.com/evil/shop/pull/412");
        warns("PR #412", "https://github.com/evil/shop/pull/1", "github.com/evil/shop/pull/1");
        warns(`${Shop}/pull/412`, `${Shop}/pull/413`, "github.com/acme/shop/pull/413");
    });

    it("is never the mark of another host, scheme, port, page or repository", () => {
        for (const href of [
            "https://github.com.evil.example.net/acme/shop/pull/412",
            "http://github.com/acme/shop/pull/412",
            "https://github.com:8443/acme/shop/pull/412",
            "https://github.com/acme/shop/pull/412/files",
            "https://github.com/acme/shop/pull/412?x=1",
            "https://github.com/acme/shop/pull/412#discussion",
        ]) {
            expect(decide("PR #412", href).form, href).toBe("site");
        }
        // Another repository's is a page of that repository, which its mark names, without the project's title nor state.
        githubIs("PR #412", "https://github.com/evil/shop/pull/412", "evil/shop");
        expect(decideLink("PR #412", `${Shop}/pull/412`)).toMatchObject({
            form: "github",
            page: { repo: "acme/shop" },
            named: true,
        });
    });

    it("follows the words of a text that names no number", () => {
        expect(decide("the fix", `${Shop}/pull/412`)).toEqual({
            form: "thing",
            thing: pr412,
            before: "the fix ",
            after: "",
        });
    });
});

describe("a local page", () => {
    it("is named by its path", () => {
        const url = "http://localhost:5173/cart";
        expect(decide(url, url)).toEqual({ form: "page", url, name: "/cart", before: "", after: "" });
        expect(decide("the cart", url)).toMatchObject({ form: "page", name: "/cart", before: "the cart " });
        expect(decide("x", "http://127.0.0.1:3000")).toMatchObject({ form: "page", name: "127.0.0.1:3000" });
        expect(decide("x", "http://[::1]:3000/a?b=1")).toMatchObject({ form: "page", name: "/a\u2026" });
        expect(decide("x", "http://shop.localhost/a")).toMatchObject({ form: "page" });
    });

    it("is not a site that only begins like one", () => {
        siteIs("the cart", "http://localhost.evil.example.net/cart", "localhost.evil.example.net");
        siteIs("the cart", "http://127.0.0.1.evil.example.net/cart", "127.0.0.1.evil.example.net");
    });
});

describe("a file", () => {
    it("is read from an address without a scheme, with its line", () => {
        expect(fileTargetOf("src/cart/total.ts")).toEqual({ path: "src/cart/total.ts" });
        expect(fileTargetOf("src/cart/total.ts:42:5")).toEqual({ path: "src/cart/total.ts", line: 42, col: 5 });
        expect(fileTargetOf("/work/shop/total.ts#L42-L50")).toEqual({ path: "/work/shop/total.ts", line: 42 });
        expect(fileTargetOf("docs/my%20plan.md#totals")).toEqual({ path: "docs/my plan.md" });
        expect(fileTargetOf("README.md")).toEqual({ path: "README.md" });
        expect(fileTargetOf("LICENSE")).toEqual({ path: "LICENSE" });
        expect(fileTargetOf("total.ts:42")).toEqual({ path: "total.ts", line: 42 });
    });

    it("is nothing that could be another thing", () => {
        for (const href of [
            "",
            null,
            "#top",
            "?a=1",
            "//server/share",
            "/%2Fserver/share",
            "\\\\server\\share",
            "javascript:alert(1)",
            "javascript%3Aalert(1)",
            "data:text/html,x",
            "file:///etc/hosts",
            "mailto:me@example.org",
            "tel:123",
            "evil.example.net/acme",
            "evil.example.net./acme",
            "evil.com",
            "src/\u202etxt.exe",
            "src/%E2%80%AEtxt.exe",
            "src/a%0Ab",
            "src/a#x\u2028y",
            "src/a%E2%80%A8b",
            "src/%",
            "..",
            "/",
            "a".repeat(2000),
        ]) {
            expect(fileTargetOf(href), String(href)).toBeNull();
        }
    });

    it("is its mark, with the words of a text that names it otherwise", () => {
        for (const label of ["total.ts:42", "total.ts", "src/cart/total.ts:42"]) {
            expect(decide(label, "src/cart/total.ts:42"), label).toMatchObject({
                form: "file",
                name: "total.ts:42",
                before: "",
            });
        }
        expect(decide("safe.ts", "src/secrets.env")).toMatchObject({ name: "secrets.env", before: "safe.ts " });
        expect(decide("the folder", "src/cart/")).toMatchObject({ name: "cart", folder: true });
    });
});

describe("an address that is never opened", () => {
    it("shows as it is written, with its hidden characters as marks", () => {
        for (const href of ["javascript:alert(1)", "data:text/html,x", "file:///etc/hosts", "molten://open"]) {
            expect(decide("go", href), href).toEqual({ form: "text", address: href });
        }
        expect(decide("go", "javascript:\u202ex")).toEqual({ form: "text", address: "javascript:<U+202E>x" });
        expect(decide("me@example.org", "mailto:me@example.org")).toEqual({ form: "text", address: "" });
    });
});

describe("a number in the agent's prose", () => {
    const found = (text: string) => bareNumbersIn(text).map((bare) => text.slice(bare.start, bare.end));

    it("is found alone or with the word before it", () => {
        expect(found("PR #412 closes #398, then (#7) and Ticket #9.")).toEqual(["PR #412", "#398", "#7", "Ticket #9"]);
        expect(bareNumbersIn("issue #398")).toEqual([{ start: 0, end: 10, number: 398, kind: "ticket" }]);
        expect(found("PRs #1 and #2")).toEqual(["#1", "#2"]);
    });

    it("is not a colour, an anchor, a decimal, or another repository's", () => {
        expect(found("#fff #12ab #0 a#12 x/#12 other/repo#12 other/repo #12 ##12 #12.5 &#12; #12-3")).toEqual([]);
        expect(found("")).toEqual([]);
    });

    it("is a thing only when MoltenTerm knows it as that", () => {
        expect(bareThing(412, "pr", project)).toBe(pr412);
        expect(bareThing(412, undefined, project)).toBe(pr412);
        expect(bareThing(412, "ticket", project)).toBeNull();
        expect(bareThing(5, "pr", project)).toBeNull();
        expect(bareThing(412, "pr", undefined)).toBeNull();
    });
});

describe("the address as it is shown", () => {
    it("drops only what every web address has", () => {
        expect(shownAddress("https://evil.example.net/")).toBe("evil.example.net");
        expect(shownAddress("http://evil.example.net/a/")).toBe("http://evil.example.net/a/");
    });
});
