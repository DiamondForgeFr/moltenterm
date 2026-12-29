// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

import { ClientModel } from "@/app/store/client-model";
import { atom } from "jotai";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { I18nModel } from "../i18n/i18n";
import en from "../i18n/locales/en.json";
import fr from "../i18n/locales/fr.json";
import { MoltentermNotification, NotificationKeyPrefix } from "../notifications-model";
import { AgentBar } from "../reviews/reviews-agent-bar";
import { TrustPrompt } from "./runs-view";
import { trustAskDirs, trustAskOf, trustReviewAction, TrustReviewGesture } from "./trust-approval-model";

function inFrench<T>(fn: () => T): T {
    const i18n = I18nModel.getInstance();
    try {
        i18n.setLanguageSetting("fr");
        return fn();
    } finally {
        i18n.setLanguageSetting("");
    }
}

function trustEntry(over: Partial<MoltentermNotification> = {}): MoltentermNotification {
    return {
        id: "n1",
        key: "molten:trust:/p/App",
        source: "trust",
        title: "App's commands need your approval",
        kind: "warning",
        time: 1,
        updated: 1,
        read: false,
        actions: [
            {
                id: "review",
                label: "Review the commands",
                kind: "gesture",
                gesture: TrustReviewGesture,
                args: { dir: "/p/App", blockids: ["b1", "b2"] },
            },
        ],
        ...over,
    };
}

vi.mock("react-dom", async (importOriginal) => {
    const actual = await importOriginal<typeof import("react-dom")>();
    return { ...actual, createPortal: (node: React.ReactNode) => node };
});

beforeAll(() => {
    vi.stubGlobal("document", { body: {} });
});

// The notifications every window reads from the client's meta: set before the store is first read.
ClientModel.getInstance().clientAtom = atom({
    meta: {
        [NotificationKeyPrefix + "n1"]: trustEntry(),
        [NotificationKeyPrefix + "n2"]: trustEntry({
            id: "n2",
            key: "molten:trust:/p/Old",
            resolved: 5,
            actions: [
                {
                    id: "review",
                    label: "Review the commands",
                    kind: "gesture",
                    gesture: TrustReviewGesture,
                    args: { dir: "/p/Old", blockids: ["b9"] },
                },
            ],
        }),
    },
} as unknown as Client);

describe("trust approval (#1017)", () => {
    it("finds the folder an agent's refused run waits on, while the question is open", () => {
        expect(trustAskOf([trustEntry()], "b2")).toBe("/p/App");
        expect(trustAskOf([trustEntry()], "b3")).toBe("");
        expect(trustAskOf([trustEntry({ resolved: 10 })], "b1")).toBe("");
        expect(trustAskOf([trustEntry({ source: "ci" })], "b1")).toBe("");
        expect(trustAskOf([trustEntry()], "")).toBe("");
    });

    it("lists every folder whose commands wait, once each, while the question is open (#2314)", () => {
        const other = trustEntry({
            id: "n3",
            actions: [
                {
                    id: "review",
                    label: "Review the commands",
                    kind: "gesture",
                    gesture: TrustReviewGesture,
                    args: { dir: "/p/Other", blockids: ["b7"] },
                },
            ],
        });
        expect(trustAskDirs([trustEntry(), other, trustEntry({ id: "n4" })])).toEqual(["/p/App", "/p/Other"]);
        expect(trustAskDirs([trustEntry({ resolved: 10 }), trustEntry({ source: "ci" })])).toEqual([]);
        expect(trustAskDirs(null)).toEqual([]);
    });

    it("opens the sheet from the notification itself, and only for a trust notification", () => {
        expect(trustReviewAction(trustEntry())?.id).toBe("review");
        expect(trustReviewAction(trustEntry({ source: "build" }))).toBeNull();
    });

    it("offers Review the commands on the refused agent's Reviews line only", () => {
        const refused = renderToStaticMarkup(
            <AgentBar
                facts={{ kind: "panel", blockId: "b1", agent: "claude", name: "Olivia", state: "waiting", since: 1 }}
            />
        );
        expect(refused).toContain('data-testid="reviews-agent-trust"');
        expect(refused).toContain(en.reviewsAgents.trustReview);
        expect(refused).toMatch(/<button class="[^"]*\bmolten-btn\b[^"]*"[^>]*data-testid="reviews-agent-trust"/);
        for (const blockId of ["b5", "b9"]) {
            const other = renderToStaticMarkup(
                <AgentBar
                    facts={{ kind: "panel", blockId, agent: "claude", name: "Olivia", state: "waiting", since: 1 }}
                />
            );
            expect(other).not.toContain("reviews-agent-trust");
        }
    });

    it("approves without running: Trust instead of Trust and run, the folder and the exact commands", () => {
        const info = { hash: "h", commands: [{ kind: "ci", id: "test", title: "Tests", run: "npm test", cwd: "web" }] };
        const props = { projectName: "App", dir: "/p/App", info, onTrust: () => {}, onCancel: () => {} };
        const approve = renderToStaticMarkup(<TrustPrompt {...props} approveOnly />);
        expect(approve).toContain(">" + en.mc.trust.trust + "<");
        expect(approve).not.toContain(en.mc.trust.trustAndRun);
        expect(approve).toContain("/p/App");
        expect(approve).toContain("web$ npm test");
        const run = renderToStaticMarkup(<TrustPrompt {...props} />);
        expect(run).toContain(en.mc.trust.trustAndRun);
        expect(run).not.toContain("mc-trust-where");
    });

    // The server words each job's line from the placement the file gives it and the project's switch (#2981), so the sheet
    // never promises "when this computer is loaded" to a job that goes remote every time, or to one that always runs here.
    const SheetPlacement = en.server.mission.ci.placement.sheet;
    const escaped = (text: string) => text.replace(/'/g, "&#x27;");
    const sheetCommands = [
        {
            kind: "ci",
            id: "everywhere",
            run: "a",
            remote: ["wf / Public"],
            where: "by the repository's visibility",
            wheretext: { code: "mission.ci.placement.sheet.byVisibility", vars: { jobs: "wf / Public" } },
        },
        {
            kind: "ci",
            id: "never",
            run: "b",
            placement: "loaded",
            remote: ["wf / NoSwitch"],
            where: "runs here",
            wheretext: {
                code: "mission.ci.placement.sheet.noOverflow",
                vars: { trunk: "develop", jobs: "wf / NoSwitch" },
            },
        },
        {
            kind: "ci",
            id: "gold",
            run: "c",
            pinned: true,
            where: "needs this computer",
            wheretext: { code: "mission.ci.placement.sheet.pinned" },
        },
        { kind: "ci", id: "plain", run: "d" },
        {
            kind: "cioverflow",
            id: "overflow",
            run: "github-actions, workflows of origin/develop, by repository visibility",
        },
    ];

    it("shows where each job goes and why, not a rule that holds for another job (#2981)", () => {
        const info = { hash: "h", commands: sheetCommands };
        const html = renderToStaticMarkup(
            <TrustPrompt projectName="App" dir="/p/App" info={info} onTrust={() => {}} onCancel={() => {}} />
        );
        expect(html).toContain(escaped(SheetPlacement.byVisibility.replace("{jobs}", "wf / Public")));
        expect(html).toContain(
            escaped(SheetPlacement.noOverflow.replace("{trunk}", "develop").replace("{jobs}", "wf / NoSwitch"))
        );
        expect(html).toContain(SheetPlacement.pinned);
        expect(html.match(/data-testid="mc-trust-where"/g)).toHaveLength(3);
        expect(html).not.toContain("When this computer is loaded, these remote jobs give its verdict");
        expect(html).toContain("github-actions, workflows of origin/develop, by repository visibility");
    });

    it("words the lines in French too, and shows the English the server sent for a code it does not know", () => {
        const french = inFrench(() =>
            renderToStaticMarkup(
                <TrustPrompt
                    projectName="App"
                    dir="/p/App"
                    info={{ hash: "h", commands: sheetCommands }}
                    onTrust={() => {}}
                    onCancel={() => {}}
                />
            )
        );
        expect(french).toContain(escaped(fr.server.mission.ci.placement.sheet.pinned));
        expect(french).toContain(
            escaped(
                fr.server.mission.ci.placement.sheet.noOverflow
                    .replace("{trunk}", "develop")
                    .replace("{jobs}", "wf / NoSwitch")
            )
        );
        const unknown = renderToStaticMarkup(
            <TrustPrompt
                projectName="App"
                dir="/p/App"
                info={{
                    hash: "h",
                    commands: [
                        {
                            kind: "ci",
                            id: "x",
                            run: "a",
                            where: "runs here: said in English",
                            wheretext: { code: "mission.ci.placement.sheet.nope" },
                        },
                    ],
                }}
                onTrust={() => {}}
                onCancel={() => {}}
            />
        );
        expect(unknown).toContain("runs here: said in English");
    });
});
