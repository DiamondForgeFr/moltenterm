// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

import { describe, expect, it, vi } from "vitest";
import {
    cookieInSite,
    cookieScope,
    cookieToSetDetails,
    copySiteSignIn,
    registrableDomainOf,
    type CookieLike,
} from "./moltenterm-private-copy";

const Now = Date.UTC(2026, 11, 1);
const InAYear = Now / 1000 + 365 * 24 * 3600;

function cookie(name: string, domain: string, patch: Partial<CookieLike> = {}): CookieLike {
    return {
        name,
        value: `invented-${name}`,
        domain,
        hostOnly: !domain.startsWith("."),
        path: "/",
        secure: true,
        httpOnly: true,
        session: false,
        expirationDate: InAYear,
        sameSite: "lax",
        ...patch,
    };
}

// A session as the copy sees it: a jar to read and a jar to set, each with spies, so what is read, set and removed is seen.
function jar(cookies: CookieLike[]) {
    return {
        cookies: {
            get: vi.fn(async (filter: { url?: string }) => {
                if (filter?.url == null) {
                    return cookies as any[];
                }
                const host = new URL(filter.url).hostname;
                return cookies.filter((c) => {
                    const domain = c.domain.replace(/^\./, "");
                    return c.hostOnly ? domain === host : host === domain || host.endsWith("." + domain);
                }) as any[];
            }),
            set: vi.fn(async (_details: unknown) => {}),
            remove: vi.fn(async () => {}),
            flushStore: vi.fn(async () => {}),
        },
    };
}

const Source = [
    cookie("app", "app.facturo.example"),
    cookie("site", ".facturo.example", { hostOnly: false }),
    cookie("account", "compte.facturo.example"),
    cookie("other", "autre.example"),
    cookie("lookalike", "facturo.example.evil.example"),
    cookie("suffixlike", "notfacturo.example"),
    cookie("alice", "alice.github.io"),
    cookie("bob", "bob.github.io"),
];

describe("the registrable domain (the Public Suffix List, private section included) (#2727)", () => {
    it("places a host under its site, and a private suffix's tenants apart", () => {
        expect(registrableDomainOf("app.facturo.example")).toBe("facturo.example");
        expect(registrableDomainOf("facturo.example")).toBe("facturo.example");
        expect(registrableDomainOf("www.example.co.uk")).toBe("example.co.uk");
        expect(registrableDomainOf("alice.github.io")).toBe("alice.github.io");
        expect(registrableDomainOf("bob.github.io")).toBe("bob.github.io");
        expect(registrableDomainOf("shop.vercel.app")).toBe("shop.vercel.app");
        expect(registrableDomainOf("github.io")).toBe("");
        expect(registrableDomainOf("co.uk")).toBe("");
    });
});

describe("what the copy takes for a page (#2727)", () => {
    it("is the site and its subdomains for a host of a site", () => {
        expect(cookieScope("https://app.facturo.example/invoices?x=1")).toEqual({
            kind: "site",
            site: "facturo.example",
        });
        expect(cookieScope("https://alice.github.io/")).toEqual({ kind: "site", site: "alice.github.io" });
    });

    it("is only what the page receives for an IP address, localhost, a single label or a suffix", () => {
        for (const url of [
            "http://127.0.0.1:3000/a",
            "http://[::1]:8080/",
            "http://localhost:5173/",
            "http://intranet/",
            "https://github.io/",
            "https://co.uk/",
        ]) {
            expect(cookieScope(url), url).toEqual({ kind: "address", url: new URL(url).href });
        }
    });

    it("is nothing for a page that is not a web page", () => {
        for (const url of ["about:blank", "file:///tmp/a.html", "data:text/html,x", "javascript:0", "not a url", ""]) {
            expect(cookieScope(url), url).toBeNull();
        }
    });

    it("keeps a cookie whose domain is the site or a subdomain of it, and never a lookalike", () => {
        expect(cookieInSite(cookie("a", "facturo.example"), "facturo.example")).toBe(true);
        expect(cookieInSite(cookie("a", ".facturo.example"), "facturo.example")).toBe(true);
        expect(cookieInSite(cookie("a", "deep.app.facturo.example"), "facturo.example")).toBe(true);
        expect(cookieInSite(cookie("a", "facturo.example.evil.example"), "facturo.example")).toBe(false);
        expect(cookieInSite(cookie("a", "notfacturo.example"), "facturo.example")).toBe(false);
        expect(cookieInSite(cookie("a", ""), "facturo.example")).toBe(false);
        expect(cookieInSite({} as CookieLike, "facturo.example")).toBe(false);
    });
});

describe("the cookie as it is set again (#2727)", () => {
    it("keeps httpOnly, secure, sameSite, the path and the expiry, and a host-only cookie host-only", () => {
        const hostOnly = cookieToSetDetails(cookie("__Host-id", "app.facturo.example", { sameSite: "strict" }), Now);
        expect(hostOnly).toEqual({
            url: "https://app.facturo.example/",
            name: "__Host-id",
            value: "invented-__Host-id",
            path: "/",
            secure: true,
            httpOnly: true,
            sameSite: "strict",
            expirationDate: InAYear,
        });
        expect(hostOnly.domain).toBeUndefined();
        const domainCookie = cookieToSetDetails(
            cookie("site", ".facturo.example", { hostOnly: false, path: "/app" }),
            Now
        );
        expect(domainCookie.domain).toBe(".facturo.example");
        expect(domainCookie.url).toBe("https://facturo.example/app");
        expect(domainCookie.path).toBe("/app");
    });

    it("sets a session cookie with no expiry, an insecure one on http, and an unknown sameSite as unspecified", () => {
        const session = cookieToSetDetails(cookie("s", "a.example", { session: true, expirationDate: undefined }), Now);
        expect(session.expirationDate).toBeUndefined();
        const plain = cookieToSetDetails(
            cookie("p", "a.example", { secure: false, httpOnly: false, sameSite: "weird" }),
            Now
        );
        expect(plain.url).toBe("http://a.example/");
        expect(plain).toMatchObject({ secure: false, httpOnly: false, sameSite: "unspecified" });
        expect(cookieToSetDetails(cookie("n", "a.example", { sameSite: "no_restriction" }), Now).sameSite).toBe(
            "no_restriction"
        );
    });

    it("skips an expired cookie, one with no domain and one that is not text", () => {
        expect(cookieToSetDetails(cookie("old", "a.example", { expirationDate: Now / 1000 - 5 }), Now)).toBeNull();
        expect(cookieToSetDetails(cookie("none", ""), Now)).toBeNull();
        expect(cookieToSetDetails({ name: 3 as any, value: "v", domain: "a.example" }, Now)).toBeNull();
        expect(cookieToSetDetails(null, Now)).toBeNull();
    });
});

describe("copying a site's sign-in to a discreet session (#2727)", () => {
    it("copies the site's cookies and its subdomains', and no other site's", async () => {
        const source = jar(Source);
        const target = jar([]);
        const result = await copySiteSignIn(source, target, "https://app.facturo.example/invoices", Now);
        const set = target.cookies.set.mock.calls.map((c) => (c[0] as any).name).sort();
        expect(set).toEqual(["account", "app", "site"]);
        expect(result).toEqual({ copied: 3, skipped: 0 });
    });

    it("does not copy a sibling tenant of a private suffix, and copies the one's own", async () => {
        const source = jar(Source);
        const target = jar([]);
        await copySiteSignIn(source, target, "https://alice.github.io/", Now);
        expect(target.cookies.set.mock.calls.map((c) => (c[0] as any).name)).toEqual(["alice"]);
    });

    it("copies only what the page receives for an IP address or localhost", async () => {
        const local = [cookie("dev", "localhost"), cookie("elsewhere", "other.example"), cookie("ip", "127.0.0.1")];
        for (const [url, name] of [
            ["http://localhost:3000/", "dev"],
            ["http://127.0.0.1:3000/", "ip"],
        ]) {
            const source = jar(local);
            const target = jar([]);
            await copySiteSignIn(source, target, url, Now);
            expect(source.cookies.get).toHaveBeenCalledWith({ url: new URL(url).href });
            expect(target.cookies.set.mock.calls.map((c) => (c[0] as any).name)).toEqual([name]);
        }
    });

    it("writes nothing to the source session", async () => {
        const source = jar(Source);
        await copySiteSignIn(source, jar([]), "https://app.facturo.example/", Now);
        expect(source.cookies.set).not.toHaveBeenCalled();
        expect(source.cookies.remove).not.toHaveBeenCalled();
        expect(source.cookies.flushStore).not.toHaveBeenCalled();
        expect(Source[0].value).toBe("invented-app");
    });

    it("copies nothing for a page that is not a web page, and counts what it skipped", async () => {
        const source = jar(Source);
        const target = jar([]);
        expect(await copySiteSignIn(source, target, "about:blank", Now)).toEqual({ copied: 0, skipped: 0 });
        expect(source.cookies.get).not.toHaveBeenCalled();
        const expired = jar([
            cookie("a", "facturo.example"),
            cookie("old", "facturo.example", { expirationDate: Now / 1000 - 9 }),
        ]);
        expect(await copySiteSignIn(expired, jar([]), "https://facturo.example/", Now)).toEqual({
            copied: 1,
            skipped: 1,
        });
        const refusing = jar(Source);
        const jarRefusing = jar([]);
        jarRefusing.cookies.set.mockRejectedValueOnce(new Error("refused"));
        expect(await copySiteSignIn(refusing, jarRefusing, "https://app.facturo.example/", Now)).toEqual({
            copied: 2,
            skipped: 1,
        });
    });

    it("names no cookie, value, domain or address in any log or error", async () => {
        const logs = [vi.spyOn(console, "log"), vi.spyOn(console, "error"), vi.spyOn(console, "warn")];
        for (const spy of logs) spy.mockImplementation(() => {});
        const target = jar([]);
        target.cookies.set.mockRejectedValue(new Error("https://app.facturo.example invented-app"));
        await copySiteSignIn(jar(Source), target, "https://app.facturo.example/", Now);
        for (const spy of logs) {
            expect(spy).not.toHaveBeenCalled();
            spy.mockRestore();
        }
    });
});
