// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

import { describe, expect, it } from "vitest";
import {
    authorityText,
    HttpAuthAsk,
    httpAuthKeyAction,
    httpAuthMayAsk,
    httpAuthView,
    isHttpAuthAsk,
    makeAuthRecord,
    MaxHttpAuthRefusals,
    nextAttempt,
    noteDeclined,
    noteGiven,
    noteNavigation,
    requestScheme,
    validHttpAuthAnswer,
} from "./http-auth";

const Ask: HttpAuthAsk = {
    requestid: "r1",
    host: "intranet.exemple.dev",
    proxy: false,
    scheme: "https",
    site: "",
    refused: false,
    left: 3,
    user: "",
};

describe("which challenges may raise the dialog (#2726)", () => {
    const page = "https://intranet.exemple.dev/app";

    it("lets a proxy ask, whatever the request", () => {
        expect(httpAuthMayAsk({ url: "https://other.exemple.dev/x" }, { isProxy: true }, page, null)).toBe(true);
    });

    it("lets the main frame's navigation in flight ask, wherever it goes, and not a navigation that is not it", () => {
        const main = "https://other.exemple.dev/login";
        expect(httpAuthMayAsk({ url: main, isRequestForNavigation: true }, {}, page, main)).toBe(true);
        expect(httpAuthMayAsk({ url: main + "#top", isRequestForNavigation: true }, {}, page, main)).toBe(true);
        expect(httpAuthMayAsk({ url: main, isRequestForNavigation: true }, {}, page, main + "?next=1")).toBe(false);
        expect(httpAuthMayAsk({ url: main }, {}, page, main)).toBe(false);
        expect(httpAuthMayAsk({ url: main, isRequestForNavigation: true }, {}, page, null)).toBe(false);
    });

    it("cancels the navigation of an iframe of another origin, which Electron also calls a navigation", () => {
        const main = "https://other.exemple.dev/login";
        const frame = { url: "https://tracker.exemple.dev/frame", isRequestForNavigation: true };
        expect(httpAuthMayAsk(frame, {}, page, null)).toBe(false);
        expect(httpAuthMayAsk(frame, {}, page, main)).toBe(false);
    });

    it("lets an iframe and a sub-resource of the page's own origin ask", () => {
        expect(httpAuthMayAsk({ url: "https://intranet.exemple.dev/api.json" }, {}, page, null)).toBe(true);
        expect(
            httpAuthMayAsk({ url: "https://intranet.exemple.dev/frame", isRequestForNavigation: true }, {}, page, null)
        ).toBe(true);
    });

    it("cancels a sub-resource of another origin, host, port or scheme without a word", () => {
        for (const url of [
            "https://tracker.exemple.dev/pixel.gif",
            "https://intranet.exemple.dev:8443/api.json",
            "http://intranet.exemple.dev/api.json",
            "intranet.exemple.dev",
            "",
        ]) {
            expect(httpAuthMayAsk({ url }, {}, page, null), url).toBe(false);
            expect(httpAuthMayAsk({ url, isRequestForNavigation: true }, {}, page, null), url).toBe(false);
        }
        expect(httpAuthMayAsk({ url: "https://intranet.exemple.dev/x" }, {}, "about:blank", null)).toBe(false);
        expect(httpAuthMayAsk(null, null, page, null)).toBe(false);
    });

    it("reads the scheme of the request", () => {
        expect(requestScheme("http://recette.exemple.dev:8080/")).toBe("http");
        expect(requestScheme("https://intranet.exemple.dev/")).toBe("https");
        expect(requestScheme("not a url")).toBe("https");
    });
});

describe("how the host is named (#2726)", () => {
    it("shows the host without the port the scheme implies, and with any other", () => {
        expect(authorityText("intranet.exemple.dev", 443, "https", false)).toBe("intranet.exemple.dev");
        expect(authorityText("recette.exemple.dev", 80, "http", false)).toBe("recette.exemple.dev");
        expect(authorityText("recette.exemple.dev", 8080, "http", false)).toBe("recette.exemple.dev:8080");
        expect(authorityText("intranet.exemple.dev", 80, "https", false)).toBe("intranet.exemple.dev:80");
        expect(authorityText("intranet.exemple.dev", 0, "https", false)).toBe("intranet.exemple.dev");
    });

    it("always shows a proxy's port, which tells proxies apart", () => {
        expect(authorityText("proxy.exemple.dev", 3128, "https", true)).toBe("proxy.exemple.dev:3128");
        expect(authorityText("proxy.exemple.dev", 443, "https", true)).toBe("proxy.exemple.dev:443");
    });

    it("shows a host that mixes scripts the way the address bar does, in its ASCII form", () => {
        expect(authorityText("intrаnet.exemple.dev", 443, "https", false)).toBe("xn--intrnet-5fg.exemple.dev");
    });

    it("brackets an IPv6 address and drops control characters", () => {
        expect(authorityText("::1", 8080, "http", false)).toBe("[::1]:8080");
        expect(authorityText("[::1]", 8080, "http", false)).toBe("[::1]:8080");
        const cleaned = authorityText("host\u0007.exemple.dev\n", 443, "https", false);
        expect(Array.from(cleaned).filter((ch) => ch.charCodeAt(0) < 0x20)).toEqual([]);
        expect(cleaned).toContain("exemple.dev");
        expect(authorityText("", 443, "https", false)).toBe("");
        expect(authorityText(undefined, 443, "https", false)).toBe("");
    });
});

describe("the refusals of one authority (#2726)", () => {
    it("asks for a first attempt, with the three tries to come", () => {
        const plan = nextAttempt(makeAuthRecord(), true);
        expect(plan).toMatchObject({ action: "ask", refused: false, left: MaxHttpAuthRefusals, user: "" });
    });

    it("asks again after a refusal with the user name kept, then a last time, then cancels", () => {
        let record = noteGiven(makeAuthRecord(), "camille.martin");
        let plan = nextAttempt(record, false);
        expect(plan).toMatchObject({ action: "ask", refused: true, left: 2, user: "camille.martin" });
        record = noteGiven(plan.record, "camille.martin");
        plan = nextAttempt(record, false);
        expect(plan).toMatchObject({ action: "ask", refused: true, left: 1, user: "camille.martin" });
        record = noteGiven(plan.record, "camille.martin");
        plan = nextAttempt(record, false);
        expect(plan.action).toBe("stop");
        expect(plan.record.stopped).toBe(true);
        expect(nextAttempt(plan.record, true).action).toBe("cancel");
        expect(nextAttempt(plan.record, false).action).toBe("cancel");
    });

    it("counts one wrong password once, for every request it was refused for", () => {
        const given = noteGiven(makeAuthRecord(), "camille.martin");
        const first = nextAttempt(given, false);
        const second = nextAttempt(first.record, false);
        expect(first).toMatchObject({ action: "ask", refused: true, left: 2 });
        expect(second).toMatchObject({ action: "ask", refused: true, left: 2 });
        expect(second.record.refusals).toBe(1);
    });

    it("gives the tries back to a new request only once the credentials given were accepted", () => {
        const given = noteGiven(makeAuthRecord(), "u");
        const accepted = nextAttempt(given, true);
        expect(accepted).toMatchObject({ action: "ask", refused: false, left: 3, user: "" });
        const refused = nextAttempt(given, false);
        const again = nextAttempt(refused.record, true);
        expect(again).toMatchObject({ action: "ask", refused: true, left: 2, user: "u" });
        const twice = nextAttempt(noteGiven({ ...again.record, refusals: 2 }, "u"), true);
        expect(twice).toMatchObject({ action: "ask", refused: false, left: 3 });
        const stopped = nextAttempt(noteGiven({ ...makeAuthRecord(), refusals: 2 }, "u"), false);
        expect(stopped.action).toBe("stop");
    });

    it("keeps the count of wrong passwords over any number of new requests, until the page is loaded again", () => {
        let record = noteGiven(makeAuthRecord(), "u");
        record = nextAttempt(record, false).record;
        for (let i = 0; i < 5; i++) {
            const plan = nextAttempt(record, true);
            expect(plan).toMatchObject({ action: "ask", refused: true, left: 2, user: "u" });
            record = plan.record;
        }
        expect(nextAttempt(noteNavigation(), true)).toMatchObject({ action: "ask", refused: false, left: 3 });
    });

    it("stays silent once the user cancelled, until the page is loaded again", () => {
        const declined = noteDeclined(makeAuthRecord());
        expect(nextAttempt(declined, true).action).toBe("cancel");
        expect(nextAttempt(noteNavigation(), true).action).toBe("ask");
    });

    it("never keeps a password: a record holds counts, flags and a user name", () => {
        const record = noteGiven(makeAuthRecord(), "camille.martin");
        expect(Object.keys(record).sort()).toEqual(["declined", "gave", "lastUser", "refusals", "stopped"]);
    });
});

describe("the answer main accepts (#2726)", () => {
    it("takes two strings of a bounded length", () => {
        expect(validHttpAuthAnswer("signin", "camille.martin", "pw")).toEqual({
            decision: "signin",
            user: "camille.martin",
            pass: "pw",
        });
        expect(validHttpAuthAnswer("signin", "", "")).toEqual({ decision: "signin", user: "", pass: "" });
        expect(validHttpAuthAnswer("signin", "u".repeat(4096), "p".repeat(4096)).decision).toBe("signin");
    });

    it("takes anything else for a cancel", () => {
        expect(validHttpAuthAnswer("dismiss", "u", "p")).toEqual({ decision: "dismiss" });
        expect(validHttpAuthAnswer("signin", 1, "p")).toEqual({ decision: "dismiss" });
        expect(validHttpAuthAnswer("signin", "u", null)).toEqual({ decision: "dismiss" });
        expect(validHttpAuthAnswer("signin", "u", "p".repeat(4097))).toEqual({ decision: "dismiss" });
        expect(validHttpAuthAnswer(undefined, undefined, undefined)).toEqual({ decision: "dismiss" });
    });
});

describe("what the tab is sent, and what it shows (#2726)", () => {
    it("takes an ask for what main sends, and nothing else", () => {
        expect(isHttpAuthAsk(Ask)).toBe(true);
        expect(isHttpAuthAsk({ ...Ask, scheme: "ftp" })).toBe(false);
        expect(isHttpAuthAsk({ ...Ask, left: 4 })).toBe(false);
        expect(isHttpAuthAsk({ ...Ask, left: 1.5 })).toBe(false);
        expect(isHttpAuthAsk({ ...Ask, proxy: "yes" })).toBe(false);
        expect(isHttpAuthAsk({ ...Ask, host: 3 })).toBe(false);
        expect(isHttpAuthAsk(null)).toBe(false);
    });

    it("titles a server's challenge and a proxy's differently", () => {
        expect(httpAuthView(Ask)).toMatchObject({
            titleKey: "browser.httpAuth.title",
            sentenceKey: "browser.httpAuth.asks",
            insecure: false,
            proxyNote: false,
            refusedKey: "",
            focus: "user",
        });
        expect(httpAuthView({ ...Ask, proxy: true, host: "proxy.exemple.dev:3128" })).toMatchObject({
            titleKey: "browser.httpAuth.titleProxy",
            sentenceKey: "browser.httpAuth.asksProxy",
            proxyNote: true,
        });
    });

    it("warns about the clear connection for a plain http server only, never for a proxy", () => {
        expect(httpAuthView({ ...Ask, scheme: "http" }).insecure).toBe(true);
        expect(httpAuthView({ ...Ask, scheme: "https" }).insecure).toBe(false);
        expect(httpAuthView({ ...Ask, scheme: "http", proxy: true }).insecure).toBe(false);
    });

    it("says how many tries are left on a retry, and asks for the password again", () => {
        expect(httpAuthView({ ...Ask, refused: true, left: 2, user: "camille.martin" })).toMatchObject({
            refusedKey: "browser.httpAuth.refused",
            focus: "password",
        });
        expect(httpAuthView({ ...Ask, refused: true, left: 1 }).refusedKey).toBe("browser.httpAuth.refusedLast");
    });

    it("signs in on Enter and cancels on Escape, and leaves a composing input method alone", () => {
        expect(httpAuthKeyAction("Enter", false)).toBe("submit");
        expect(httpAuthKeyAction("Enter", true)).toBeNull();
        expect(httpAuthKeyAction("Escape", false)).toBe("dismiss");
        expect(httpAuthKeyAction("Escape", true)).toBe("dismiss");
        expect(httpAuthKeyAction("a", false)).toBeNull();
    });
});
