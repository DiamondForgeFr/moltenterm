// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The GitHub pages a link of the agent's text can lead to (#3208). First what must never be a mark, then what each mark says:
// it is read from the address that opens, and an address that could be drawn as something it is not keeps its own text.
// Every repository here is invented.

import { describe, expect, it } from "vitest";
import { githubPageOf, shortName, shortRepo } from "./conversation-github";
import { decideLink, type LinkForm, type LinkProject } from "./conversation-links";

const Shop = "https://github.com/acme/shop";
const Site = "https://github.com/acme/site";
const Sha = "a1b2c3d4e5f60718293a4b5c6d7e8f9012345678";
const project: LinkProject = {
    url: Site,
    things: new Map([
        [412, { kind: "pr", number: 412, url: `${Site}/pull/412`, title: "Version 2.4.0", state: "ready" }],
    ]),
};

const decide = (label: string, href: string) => decideLink(label, href, project);
const pageOf = (path: string) => githubPageOf(new URL(`https://github.com${path}`));

// The address alone, as an agent writes it in a sentence.
function staysAddress(href: string) {
    const form = decide(href, href);
    expect(form.form, href).toMatch(/^(site|warning)$/);
    expect(githubPageOf(new URL(href)), href).toBeNull();
}

function marked(label: string, href: string): Extract<LinkForm, { form: "github" }> {
    const form = decide(label, href);
    expect(form.form, `${label} -> ${href}`).toBe("github");
    return form as Extract<LinkForm, { form: "github" }>;
}

describe("an address that only looks like GitHub's", () => {
    it("never gets a mark, whatever its path", () => {
        for (const origin of [
            "https://github.com.evil.example.net",
            "https://notgithub.com",
            "https://www.github.com",
            "https://gist.github.com",
            "https://github.com.",
            "https://github.com:8443",
            "https://g\u0456thub.com",
            "https://github.co",
            "https://gitlab.com",
            "http://github.com",
        ]) {
            for (const path of [
                "/acme/shop",
                "/acme/shop/actions/runs/123456789",
                "/acme/shop/actions/runs/123456789/job/987654",
                "/acme/shop/pull/88",
                "/acme/shop/issues/21",
                `/acme/shop/commit/${Sha}`,
                "/acme/shop/releases/tag/v2.4.0",
                "/acme/shop/tree/main",
                "/acme/shop/compare/v1...v2",
                "/acme/shop/blob/main/total.ts#L42",
            ]) {
                staysAddress(origin + path);
                expect(decide("the page", origin + path).form, origin + path).toBe("site");
            }
        }
    });

    it("is a warning with a name before an @, even on GitHub itself", () => {
        for (const href of [
            "https://github.com@evil.example.net/acme/shop/actions/runs/1",
            "https://acme@github.com/acme/shop/actions/runs/1",
            "https://acme:x@github.com/acme/shop",
        ]) {
            expect(decide(href, href).form, href).toBe("warning");
            expect(decide("the run", href).form, href).toBe("warning");
        }
    });
});

describe("a text that names another place than the GitHub page that opens", () => {
    it("is still a warning", () => {
        for (const [label, href] of [
            ["github.com/acme/shop/actions/runs/123456789", "https://evil.example.net/acme"],
            [`${Shop}/actions/runs/123456789`, "https://github.com/evil/shop/actions/runs/123456789"],
            [`${Shop}/actions/runs/123456789`, `${Shop}/actions/runs/123456780`],
            ["acme/shop#88", "https://github.com/acme-pay/shop/pull/88"],
            ["PR #88", "https://github.com/acme/shop/pull/89"],
            [`${Shop}/blob/main/total.ts#L42`, `${Shop}/blob/main/total.ts#L43`],
            [`${Shop}/tree/a/b`, `${Shop}/tree/a%2Fb`],
            [`${Shop}/../shop-evil`, `${Shop}/../shop-evil`],
            [`${Shop}/%2e%2e/shop-evil`, `${Shop}/%2e%2e/shop-evil`],
            ["the \u202erun", `${Shop}/actions/runs/123456789`],
            ["evil.example.net", `${Shop}/actions/runs/123456789`],
        ]) {
            expect(decide(label, href).form, `${label} -> ${href}`).toBe("warning");
        }
    });

    it("is one when it says the number of another run, which the mark does not show", () => {
        const run = `${Shop}/actions/runs/123456789`;
        expect(decide("run 987654321", run).form).toBe("warning");
        expect(decide("job 987654321", `${run}/job/11223344556`).form).toBe("warning");
        expect(decide("run 123456789", run).form).toBe("github");
        expect(decide("job 11223344556", `${run}/job/11223344556`).form).toBe("github");
        expect(decide("run #412 of 20261229", run).form).toBe("github");
    });

    it("never passes for the open project: its mark says its repository beside a name", () => {
        const run = `${Site}/actions/runs/123456789`;
        for (const label of ["acme/shop", "the run of acme/shop", "acme\u2215shop", "acme\u30ceshop", "acme|shop"]) {
            expect(marked(label, run), label).toMatchObject({ named: true, before: `${label} ` });
        }
        for (const label of ["the release", "l'exécution (v2.4.0), enfin !"]) {
            expect(marked(label, run), label).toMatchObject({ named: false, before: `${label} ` });
        }
        expect(marked("acme/shop", `${Site}/pull/412`)).toMatchObject({ named: true, page: { repo: "acme/site" } });
    });

    it("keeps the agent's words beside the mark, never in it", () => {
        expect(marked("the release", `${Shop}/actions/runs/123456789`)).toMatchObject({
            page: { kind: "run", repo: "acme/shop" },
            before: "the release ",
            after: "",
        });
        expect(marked("v2.5.0", `${Shop}/releases/tag/v2.4.0`)).toMatchObject({
            page: { name: "v2.4.0" },
            before: "v2.5.0 ",
        });
        expect(marked("safe.ts", `${Shop}/blob/main/secrets.env`)).toMatchObject({
            page: { name: "secrets.env" },
            before: "safe.ts ",
        });
        expect(marked("v2\u200b.4.0", `${Shop}/releases/tag/v2.4.0`).before).toBe("v2\u200b.4.0 ");
    });
});

describe("a name that would be drawn as something it is not", () => {
    it("keeps the address", () => {
        for (const name of [
            "a%2Fb",
            "a%2fb",
            "a%5Cb",
            "%2e%2e%2fshop",
            "a%252Fb",
            "a%00b",
            "a%0Ab",
            "a%E2%80%AEtxt.exe",
            "a%E2%81%A6b",
            "a%E2%80%8Bb",
            "a%E2%80%8Fb",
            "a%D8%9Cb",
            "a%C2%ADb",
            "a%EF%BB%BFb",
            "a%E3%85%A4b",
            "a%C2%A0b",
            "%20a",
            "a%20%20b",
            "a%20",
            "a\u202eb",
            // letters that run the other way, or only look like another one
            "a%D7%90b",
            "%D0%B0cme",
            "a%CC%B8b",
            "ma%C4%B1n",
            "%C5%BFhop",
            "%EF%BD%81cme",
            "a%E2%88%95b",
            "a%E2%86%92b",
            "a%E2%80%A6b",
            // not text at all
            "a%FFb",
            "100%",
        ]) {
            for (const path of [
                `/tree/${name}`,
                `/releases/tag/${name}`,
                `/compare/${name}...main`,
                `/compare/main...${name}`,
                `/blob/main/${name}`,
                `/blob/main/${name}/total.ts`,
                `/blob/${name}/total.ts`,
            ]) {
                staysAddress(Shop + path);
            }
        }
    });

    it("keeps the address of a file whose name holds a line of its own", () => {
        for (const name of ["total.ts%3A42", "total.ts:42", "total.ts%23L42", "total.ts%3Fplain"]) {
            staysAddress(`${Shop}/blob/main/${name}`);
        }
    });

    it("keeps the address of a comparison whose sides cannot be told", () => {
        for (const range of ["main", "...", "main...", "...main", "a....b", "a...b...c", "a..b..c", "a...evil:b"]) {
            expect(pageOf(`/acme/shop/compare/${range}`), range).toBeNull();
        }
    });

    it("is not taken from an address whose own words are encoded", () => {
        for (const path of [
            "/%61cme/shop",
            "/acme/sh%6Fp",
            "/acme/shop/%70ull/88",
            "/acme/shop/actions/runs%2F1",
            "/acme/shop/actions/runs/%31",
            "/acme%2Fshop",
        ]) {
            expect(pageOf(path), path).toBeNull();
        }
    });
});

describe("a GitHub page MoltenTerm does not recognise", () => {
    it("keeps today's form", () => {
        for (const path of [
            "",
            "/",
            "/acme",
            "/settings/profile",
            "/Settings/tokens",
            "/marketplace/actions",
            "/orgs/acme",
            "/advisories/GHSA-1234",
            "//acme/shop",
            "/acme//shop",
            "/acme/..shop/x",
            "/-acme/shop",
            "/acme-/shop",
            "/acme/shop?tab=readme",
            "/acme/shop#readme",
            "/acme/shop/settings/environments",
            "/acme/shop/actions",
            "/acme/shop/actions/runs",
            "/acme/shop/actions/runs/1a",
            "/acme/shop/actions/runs/1/workflow",
            "/acme/shop/actions/runs/1/artifacts/2",
            "/acme/shop/actions/runs/1/attempts",
            "/acme/shop/actions/runs/1?pr=x",
            "/acme/shop/actions/runs/1?pr=2&x=1",
            "/acme/shop/actions/runs/1?check_suite_focus=true",
            "/acme/shop/actions/runs/1#summary",
            "/acme/shop/actions/runs/1/job/2#step:4:12",
            "/acme/shop/pull/0",
            "/acme/shop/pull/088",
            "/acme/shop/pull/88/files",
            "/acme/shop/pull/88?w=1",
            "/acme/shop/pull/88#issuecomment-1",
            "/acme/shop/pulls",
            "/acme/shop/issues/21#issuecomment-1",
            "/acme/shop/issues/new",
            "/acme/shop/commit/main",
            "/acme/shop/commit/abc",
            `/acme/shop/commit/${Sha}0`,
            `/acme/shop/commit/${Sha}#diff-1`,
            `/acme/shop/commits/${Sha}`,
            "/acme/shop/releases",
            "/acme/shop/releases/latest",
            "/acme/shop/releases/tag",
            "/acme/shop/releases/download/v1/cash.app",
            "/acme/shop/tree",
            "/acme/shop/tree//main",
            "/acme/shop/tree/main?path=x",
            "/acme/shop/blob/main",
            "/acme/shop/blob/main//total.ts",
            "/acme/shop/blob/main/README.md#install",
            "/acme/shop/blob/main/total.ts#L",
            "/acme/shop/blob/main/total.ts#L42evil",
            "/acme/shop/blob/main/total.ts?raw=1",
            "/acme/shop/blame/main/total.ts",
            "/acme/shop/edit/main/total.ts",
            "/acme/shop/compare/v1...v2?expand=1",
        ]) {
            expect(pageOf(path), path || "the root").toBeNull();
        }
        const settings = `${Shop}/settings/environments`;
        expect(decide(settings, settings)).toEqual({ form: "site", url: settings, site: "" });
        expect(decide("the settings", settings)).toMatchObject({ form: "site", site: "github.com/acme/shop" });
        expect(decide("", `${Shop}/pull/88`)).toMatchObject({ form: "site", site: "github.com/acme/shop/pull/88" });
    });
});

describe("a GitHub page", () => {
    it("says what it is, from its address", () => {
        for (const [path, kind, name] of [
            ["/actions/runs/123456789", "run", "123456789"],
            ["/actions/runs/123456789/", "run", "123456789"],
            ["/actions/runs/123456789/attempts/2", "run", "123456789"],
            ["/actions/runs/123456789?pr=88", "run", "123456789"],
            ["/actions/runs/123456789/job/987654", "job", "987654"],
            ["/actions/runs/123456789/job/987654?pr=88", "job", "987654"],
            ["/pull/88", "pr", "88"],
            ["/issues/21", "ticket", "21"],
            [`/commit/${Sha}`, "commit", "a1b2c3d"],
            ["/commit/A1B2C3D4", "commit", "a1b2c3d"],
            ["/releases/tag/v2.4.0", "version", "v2.4.0"],
            ["/releases/tag/app/v2.4.0", "version", "app/v2.4.0"],
            ["/tree/feature/88-code-promo", "branch", "feature/88-code-promo"],
            ["/tree/main/src/cart", "branch", "main/src/cart"],
            ["/compare/v2.3.0...v2.4.0", "compare", "v2.3.0 → v2.4.0"],
            ["/compare/v2.3.0..release/2.4", "compare", "v2.3.0 → release/2.4"],
            ["/blob/main/src/cart/total.ts", "file", "total.ts"],
            ["/blob/main/src/cart/total.ts#L42", "file", "total.ts:42"],
            ["/blob/main/src/cart/total.ts#L42C3-L42C9", "file", "total.ts:42"],
            ["/blob/main/src/cart/total.ts#L10-L20", "file", "total.ts:10-20"],
            ["/blob/main/app/%5Bid%5D/my%20page.tsx", "file", "my page.tsx"],
            ["/blob/main/docs/%C3%A9t%C3%A9.md", "file", "été.md"],
            ["", "repo", "acme/shop"],
            ["/", "repo", "acme/shop"],
        ]) {
            expect(pageOf(`/acme/shop${path}`), path).toEqual({ kind, name, repo: "acme/shop" });
        }
        expect(pageOf("/Acme-Inc/.github")).toEqual({
            kind: "repo",
            name: "Acme-Inc/.github",
            repo: "Acme-Inc/.github",
        });
    });

    it("is its mark alone when the text is the address", () => {
        const href = `${Shop}/actions/runs/123456789`;
        for (const label of [href, "github.com/acme/shop/actions/runs/123456789"]) {
            expect(decide(label, href), label).toEqual({
                form: "github",
                page: { kind: "run", name: "123456789", repo: "acme/shop" },
                url: href,
                named: true,
                before: "",
                after: "",
            });
        }
    });

    it("names its repository when it is not the open project's", () => {
        expect(marked(`${Site}/actions/runs/1`, `${Site}/actions/runs/1`).named).toBe(false);
        expect(marked("https://github.com/Acme/Site/tree/main", "https://github.com/Acme/Site/tree/main").named).toBe(
            false
        );
        expect(marked(`${Site}-evil/tree/main`, `${Site}-evil/tree/main`).named).toBe(true);
        const alone = decideLink(`${Site}/tree/main`, `${Site}/tree/main`);
        expect(alone).toMatchObject({ form: "github", named: true });
    });

    it("takes the place of a text that only says the same", () => {
        for (const [label, path] of [
            ["PR #88", "/pull/88"],
            ["#88", "/pull/88"],
            ["acme/shop#88", "/pull/88"],
            ["total.ts:42", "/blob/main/src/cart/total.ts#L42"],
            ["src/cart/total.ts", "/blob/main/src/cart/total.ts#L42"],
            ["total.ts:10-20", "/blob/main/src/cart/total.ts#L10-L20"],
            ["README.md", "/blob/main/README.md"],
            ["v2.4.0", "/releases/tag/v2.4.0"],
            ["feature/88-code-promo", "/tree/feature/88-code-promo"],
            ["v2.3.0...v2.4.0", "/compare/v2.3.0...v2.4.0"],
            ["a1b2c3d", `/commit/${Sha}`],
            ["a1b2c3d4e5", `/commit/${Sha}`],
            ["acme/shop", ""],
        ]) {
            expect(marked(label, Shop + path), label).toMatchObject({ before: "", after: "" });
        }
        expect(marked("the fix (PR #88) of it", `${Shop}/pull/88`)).toMatchObject({
            before: "the fix (",
            after: ") of it",
        });
        for (const [label, path] of [
            ["total.ts:43", "/blob/main/src/cart/total.ts#L42"],
            ["otal.ts", "/blob/main/src/cart/total.ts"],
            ["a1b2c3", `/commit/${Sha}`],
            ["123456789", "/actions/runs/123456789"],
        ]) {
            expect(marked(label, Shop + path), label).toMatchObject({ before: `${label} ` });
        }
    });

    it("is the project's own mark for a pull request or a ticket of the open project", () => {
        const href = `${Site}/pull/412`;
        expect(decide(href, href)).toMatchObject({ form: "thing", thing: { number: 412, state: "ready" } });
        expect(decide("the fix", href)).toMatchObject({ form: "thing", thing: { number: 412 }, before: "the fix " });
    });
});

describe("a long name", () => {
    it("loses its middle and keeps its end", () => {
        expect(shortName("checkout-summary-with-promo-codes-and-shipping.test.tsx:128")).toBe(
            "checkout-summary-wi…g.test.tsx:128"
        );
        expect(shortName("feature/2041-arrondir-les-montants-avant-la-livraison")).toBe(
            "feature/2041-arrond…t-la-livraison"
        );
        expect(shortName("total.ts:42")).toBe("total.ts:42");
        expect(shortName("a".repeat(34))).toBe("a".repeat(34));
        expect(shortName("a".repeat(5000))).toHaveLength(34);
    });

    it("keeps both sides of a comparison", () => {
        expect(shortName("release/2.3.0-rc.1 → feature/2041-arrondir-les-montants")).toBe(
            "release/…0-rc.1 → feature/…ntants"
        );
        expect(shortName("v2.3.0 → feature/2041-arrondir-les-montants")).toBe("v2.3.0 → feature/2041-a…s-montants");
        expect(shortName("v2.3.0 → v2.4.0")).toBe("v2.3.0 → v2.4.0");
    });

    it("keeps the owner of its repository whole", () => {
        expect(shortRepo("acme/shop")).toBe("acme/shop");
        expect(shortRepo("northwind-commerce/storefront-checkout-service")).toBe("northwind-commerce/storefront…");
        const owner = "northwind-commerce-international-europe";
        expect(shortRepo(`${owner}/storefront`)).toBe(`${owner}/…`);
    });
});
