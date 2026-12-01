// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The sign-in a discreet page keeps (#2727). A normal page becomes discreet in a session of its own, in memory, seeded with
// the cookies of its site so the site still knows the developer: the cookies of the page's registrable domain and of its
// subdomains, and no other site's. The registrable domain comes from the whole Public Suffix List, private section
// included (tldts), so `alice.github.io` is its own site and shares nothing with `bob.github.io`, and a host the list
// cannot place (an IP address, `localhost`, a single label, or a host that is itself a suffix) gets only the cookies the
// page receives today.
//
// Nothing is written to the source session. Nothing here logs a name, a value, a domain or an address: a log line is a
// fixed sentence, and the counts that come back are numbers.

import { getDomain } from "tldts";

export type CookieLike = {
    name?: string;
    value?: string;
    domain?: string;
    hostOnly?: boolean;
    path?: string;
    secure?: boolean;
    httpOnly?: boolean;
    session?: boolean;
    expirationDate?: number;
    sameSite?: string;
};

// The cookies of a site and its subdomains, or only the ones one address receives.
export type CookieScope = { kind: "site"; site: string } | { kind: "address"; url: string };

const SameSites = ["unspecified", "no_restriction", "lax", "strict"];

export type DomainOf = (host: string) => string;

// The registrable domain of a host, the private section of the list included; "" when the list cannot place it.
export function registrableDomainOf(host: string): string {
    return getDomain(host, { allowPrivateDomains: true }) ?? "";
}

function hostnameOf(url: URL): string {
    return url.hostname.replace(/^\[|\]$/g, "").toLowerCase();
}

function isAddress(host: string): boolean {
    return /^\d{1,3}(\.\d{1,3}){3}$/.test(host) || host.includes(":");
}

// What to copy for a page: null when the page is not a web page (nothing to copy).
export function cookieScope(pageUrl: string, domainOf: DomainOf = registrableDomainOf): CookieScope {
    let url: URL;
    try {
        url = new URL(pageUrl);
    } catch {
        return null;
    }
    if (url.protocol !== "http:" && url.protocol !== "https:") {
        return null;
    }
    const host = hostnameOf(url);
    if (host === "" || host === "localhost" || !host.includes(".") || isAddress(host)) {
        return { kind: "address", url: url.href };
    }
    const site = (domainOf(host) ?? "").toLowerCase();
    if (site === "") {
        return { kind: "address", url: url.href };
    }
    return { kind: "site", site };
}

// Whether a cookie belongs to the site: its domain, without the leading dot, is the site or a subdomain of it. The filter
// is applied again after the cookies are read, and never left to the read alone.
export function cookieInSite(cookie: CookieLike, site: string): boolean {
    const domain = (cookie?.domain ?? "").replace(/^\./, "").toLowerCase();
    return domain !== "" && (domain === site || domain.endsWith("." + site));
}

// What Electron needs to set the cookie in another session, or null when it is not worth setting (expired, no domain).
export function cookieToSetDetails(cookie: CookieLike, nowMs: number): Electron.CookiesSetDetails {
    const domain = (cookie?.domain ?? "").replace(/^\./, "");
    if (domain === "" || typeof cookie.name !== "string" || typeof cookie.value !== "string") {
        return null;
    }
    const secure = cookie.secure === true;
    const path = typeof cookie.path === "string" && cookie.path.startsWith("/") ? cookie.path : "/";
    const details: Electron.CookiesSetDetails = {
        url: `${secure ? "https" : "http"}://${domain}${path}`,
        name: cookie.name,
        value: cookie.value,
        path,
        secure,
        httpOnly: cookie.httpOnly === true,
        sameSite: (SameSites.includes(cookie.sameSite) ? cookie.sameSite : "unspecified") as any,
    };
    // A host-only cookie stays host-only (its `__Host-` rules with it): the domain is given only for a domain cookie.
    if (cookie.hostOnly !== true) {
        details.domain = cookie.domain.startsWith(".") ? cookie.domain : "." + cookie.domain;
    }
    if (cookie.session !== true && typeof cookie.expirationDate === "number") {
        if (cookie.expirationDate * 1000 <= nowMs) {
            return null;
        }
        details.expirationDate = cookie.expirationDate;
    }
    return details;
}

export type CopyResult = { copied: number; skipped: number };

type CookieJar = {
    get(filter: Electron.CookiesGetFilter): Promise<Electron.Cookie[]>;
    set(details: Electron.CookiesSetDetails): Promise<void>;
};

// Copies the page's site sign-in from the session the page lives in to the discreet session. The source is only read.
export async function copySiteSignIn(
    source: { cookies: Pick<CookieJar, "get"> },
    target: { cookies: Pick<CookieJar, "set"> },
    pageUrl: string,
    nowMs: number,
    domainOf: DomainOf = registrableDomainOf
): Promise<CopyResult> {
    const scope = cookieScope(pageUrl, domainOf);
    if (scope == null) {
        return { copied: 0, skipped: 0 };
    }
    let found: Electron.Cookie[];
    if (scope.kind === "site") {
        found = (await source.cookies.get({})).filter((cookie) => cookieInSite(cookie, scope.site));
    } else {
        found = await source.cookies.get({ url: scope.url });
    }
    let copied = 0;
    let skipped = 0;
    for (const cookie of found) {
        const details = cookieToSetDetails(cookie, nowMs);
        if (details == null) {
            skipped += 1;
            continue;
        }
        try {
            await target.cookies.set(details);
            copied += 1;
        } catch {
            skipped += 1;
        }
    }
    return { copied, skipped };
}
