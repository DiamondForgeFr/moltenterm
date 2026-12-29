// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// Brokk's Notifications panel with the grouped cards of pull requests (FR-BOSS-016), on invented projects and invented
// pull requests, drawn by the real panel from the real model: the card of the pull requests that wait for you to unblock
// them (red when a failure blocks one, violet when only your gesture is missing), the card of those that wait for your
// merge, a card seen already, and a project whose single pull request keeps today's row.
// ?lang=fr the interface language, ?theme=light the light theme, ?contexts=1 two contexts (the card then names its
// context), ?w=420 the panel's width.

import { useEffect, useState } from "react";
import { buildToHandle, ToHandleInput } from "../../moltenterm-shell/boss/boss-to-handle-model";
import { buildNotes } from "../../moltenterm-shell/boss/brokk-notes-model";
import { NotificationsPanel } from "../../moltenterm-shell/boss/brokk-notes-panel";
import { DefaultVisitSettings } from "../../moltenterm-shell/boss/brokk-visit-events";
import type { BrokkActions } from "../../moltenterm-shell/boss/use-brokk-actions";
import { I18nModel } from "../../moltenterm-shell/i18n/i18n";
import type { ReviewPr, ReviewsAnswer } from "../../moltenterm-shell/reviews/reviews-model";

import "../../moltenterm-shell/boss/brokk-group.css";
import "../../moltenterm-shell/molten-button.css";
import "../../moltenterm-shell/moltenterm-shell.css";
import "../../moltenterm-shell/suite/button.css";

const query = new URLSearchParams(globalThis.location?.search);
if (query.get("lang")) {
    I18nModel.getInstance().setLanguageSetting(query.get("lang"));
}
if (query.get("theme") === "light") {
    globalThis.document?.documentElement.classList.add("mt-light", "df-light");
}
const Width = Number(query.get("w")) || 420;
const WithContexts = query.get("contexts") === "1";

const Hour = 60 * 60 * 1000;
const Forge = "/work/forge";
const Anvil = "/work/anvil";
const Loom = "/work/loom";

function pr(now: number, number: number, title: string, extra: Partial<ReviewPr> = {}): ReviewPr {
    const at = new Date(now - ((number % 7) + 1) * Hour).toISOString();
    return {
        number,
        title,
        url: `https://example.test/pull/${number}`,
        branch: `feature/${number}-change`,
        base: "develop",
        createdat: at,
        updatedat: at,
        draft: false,
        merge: "clean",
        ci: { state: "success", success: 3, failure: 0, pending: 0, checks: [] },
        report: { state: "present" },
        unpublished: 0,
        ...extra,
    } as ReviewPr;
}

function failing(now: number, number: number, title: string, check: string): ReviewPr {
    const at = new Date(now - ((number % 5) + 1) * Hour).toISOString();
    return pr(now, number, title, {
        ci: {
            state: "failure",
            success: 2,
            failure: 1,
            pending: 0,
            checks: [{ name: check, state: "failure", completedat: at }] as ReviewPr["ci"]["checks"],
        },
    });
}

function answer(dir: string, ...ready: ReviewPr[]): ReviewsAnswer {
    return { dir, state: "ok", ready, drafts: [] } as ReviewsAnswer;
}

function workspaces(): Map<string, Workspace> {
    const meta = (dir: string, context: string) => ({
        "molten:project": dir,
        ...(WithContexts ? { "molten:context": context } : {}),
    });
    return new Map<string, Workspace>([
        ["wsForge", { oid: "wsForge", name: "Atelier", color: "#ff7c0d", meta: meta(Forge, "studio") } as any],
        ["wsAnvil", { oid: "wsAnvil", name: "Fonderie", color: "#4cc38a", meta: meta(Anvil, "studio") } as any],
        ["wsLoom", { oid: "wsLoom", name: "Tissage", color: "#7aa2f7", meta: meta(Loom, "workshop") } as any],
    ]);
}

const Contexts = [
    { id: "workshop", emblem: "hammer" },
    { id: "studio", name: "Studio", emblem: "palette" },
];

const Actions: BrokkActions = {
    busyId: null,
    problem: "",
    goToSession: () => {},
    runTodo: () => {},
    openIntegration: () => {},
    reconnect: () => {},
    archive: () => async () => {},
};

function listOf(now: number) {
    const input: ToHandleInput = {
        states: { states: {}, versions: {} } as any,
        notifications: [],
        sessions: [],
        parked: {},
        readied: {},
        answers: {
            [Forge]: answer(
                Forge,
                failing(now, 2931, "Retry the sync job on a timeout", "unit-tests"),
                failing(now, 2933, "Cache the project list", "lint"),
                failing(now, 2938, "Open the archive from the badge", "unit-tests"),
                pr(now, 2935, "Rename the panel header", { merge: "conflicts" }),
                pr(now, 2937, "Trim the preview server logs", { reviewdecision: "CHANGES_REQUESTED" }),
                pr(now, 2940, "Move the settings tab", { merge: "behind" }),
                pr(now, 2941, "Show the context of a card"),
                pr(now, 2942, "Keep the Later count in view"),
                pr(now, 2943, "Fold the finished downloads"),
                pr(now, 2944, "Say the kind of wait first")
            ),
            [Anvil]: answer(
                Anvil,
                pr(now, 412, "Group the notes by place"),
                pr(now, 415, "Count the cards, not the items"),
                pr(now, 418, "Fold the merged pull requests")
            ),
            [Loom]: answer(Loom, pr(now, 77, "Weave the review comments")),
        },
        // The Anvil card was seen: its numbers are known and nothing came since.
        cards: {
            [`card:prMerge:${Anvil}`]: {
                at: now,
                grouped: true,
                seen: { "412": "ready", "415": "ready", "418": "ready" },
            },
        },
    };
    return buildToHandle(input);
}

export default function BrokkNotesPreview() {
    const [now] = useState(() => Date.now());
    const [ready, setReady] = useState(false);
    useEffect(() => {
        I18nModel.getInstance()
            .whenReady()
            .then(() => setReady(true));
    }, []);
    if (!ready) {
        return null;
    }
    const toHandle = listOf(now);
    const rows = buildNotes({ toHandle, entries: [], settings: DefaultVisitSettings, now });
    return (
        <div className="flex flex-col items-center px-6 pb-10 pt-4" data-testid="brokk-notes-preview">
            <div
                className="mt-brokk-gpanel"
                style={{
                    position: "relative",
                    opacity: 1,
                    pointerEvents: "auto",
                    transform: "none",
                    width: Width,
                    height: 760,
                }}
            >
                <NotificationsPanel
                    rows={rows}
                    parked={toHandle.parked}
                    now={now}
                    workspaces={workspaces()}
                    contexts={WithContexts ? Contexts : []}
                    highlightIds={[]}
                    actions={Actions}
                    onLeave={() => {}}
                    onClose={() => {}}
                    onListed={() => {}}
                />
            </div>
        </div>
    );
}
