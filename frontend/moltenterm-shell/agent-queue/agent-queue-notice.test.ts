// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { buildNotes, rowSourceId } from "../boss/brokk-notes-model";
import { DefaultVisitSettings } from "../boss/brokk-visit-events";
import en from "../i18n/locales/en.json";
import fr from "../i18n/locales/fr.json";
import { notificationSourceLabel, subjectOf } from "../notification-rules";
import { MoltentermNotification } from "../notifications-model";

// FR-MC-057 (#3021): the agent queue's file that could not be read is one card of Brokk's notification flow, raised by
// wavesrv (pkg/molten/review/queuelaunch.go), with no surface of its own.

const Now = Date.UTC(2026, 11, 19, 12, 0, 0);

function lookup(dict: any, key: string): unknown {
    return key.split(".").reduce((node, part) => node?.[part], dict);
}

function placeholders(text: string): string[] {
    return [...text.matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort();
}

function flatten(node: any, prefix = ""): Record<string, string> {
    const out: Record<string, string> = {};
    for (const [k, v] of Object.entries(node ?? {})) {
        if (typeof v === "string") {
            out[prefix + k] = v;
        } else {
            Object.assign(out, flatten(v, `${prefix}${k}.`));
        }
    }
    return out;
}

const AsideCard: MoltentermNotification = {
    id: "aside",
    key: "agentqueue:aside:queue.json.corrupt-1766000000000",
    source: "agentqueue",
    kind: "error",
    title: "The agent queue's file could not be read",
    message: "3 launches were set aside in `/data/queue.json.corrupt-1766000000000`: they will not start.",
    actions: [
        {
            id: "reveal",
            label: "Show in folder",
            kind: "gesture",
            gesture: "path:reveal",
            args: { path: "/data/queue.json.corrupt-1766000000000" },
            lasting: true,
        },
    ],
    time: Now - 60_000,
    updated: Now - 60_000,
    read: false,
};

describe("the card of an unreadable queue file", () => {
    it("is a card of Brokk's notes like any notification, with its source named", () => {
        const rows = buildNotes({
            toHandle: { items: [], info: [], parked: 0 },
            entries: [AsideCard],
            settings: DefaultVisitSettings,
            now: Now,
        });
        expect(rows).toHaveLength(1);
        expect(rows[0].source).toBe("entry");
        expect(rows[0].entry).toBe(AsideCard);
        expect(rowSourceId(rows[0])).toBe("agentqueue");
    });

    it("says its source in words, not as the code wavesrv stores, and is tied to no subject", () => {
        expect(notificationSourceLabel("agentqueue")).toBe("agent queue");
        expect(subjectOf("agentqueue")).toBeNull();
    });

    it("keeps the source wavesrv raises it under", () => {
        const go = readFileSync("pkg/molten/review/queuelaunch.go", "utf8");
        expect(go).toContain(`queueNoticeSource = "agentqueue"`);
        expect(go).toContain(`queueRevealGesture = "path:reveal"`);
    });
});

describe("the words of the card", () => {
    const keys = [
        "notif.source.agentqueue",
        ...Object.keys(flatten((en as any).server.notif.agentqueue)).map((k) => `server.notif.agentqueue.${k}`),
    ];

    it("are in both languages, with the same placeholders, and name no machine", () => {
        expect(keys).toEqual(
            expect.arrayContaining([
                "server.notif.agentqueue.asideTitle",
                "server.notif.agentqueue.aside.one",
                "server.notif.agentqueue.aside.other",
                "server.notif.agentqueue.aside.atLeast",
                "server.notif.agentqueue.aside.unknown",
                "server.notif.agentqueue.showInFolder",
            ])
        );
        for (const key of keys) {
            const english = lookup(en, key);
            const french = lookup(fr, key);
            expect(typeof english, key).toBe("string");
            expect(typeof french, key).toBe("string");
            expect(placeholders(french as string), key).toEqual(placeholders(english as string));
            expect(english as string, key).not.toMatch(/\b(mac|macos|finder|windows explorer)\b/i);
            expect(french as string, key).not.toMatch(/\b(mac|macos|finder|windows explorer)\b/i);
        }
    });

    it("name the launches and where they went", () => {
        for (const dict of [en, fr]) {
            for (const variant of ["one", "other", "atLeast", "unknown"]) {
                const text = lookup(dict, `server.notif.agentqueue.aside.${variant}`) as string;
                expect(placeholders(text), variant).toContain("path");
            }
            expect(placeholders(lookup(dict, "server.notif.agentqueue.aside.other") as string)).toContain("count");
            expect(placeholders(lookup(dict, "server.notif.agentqueue.aside.atLeast") as string)).toContain("count");
        }
    });
});
