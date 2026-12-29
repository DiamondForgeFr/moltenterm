// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// A ticket and its parts in the Integration panel (FR-REV-037, DS-REV-020) on invented data: ticket 420 in four parts (one
// merged, one ready, one an agent works on, one to do), ticket 418 in two (one with a review thread to settle, one an agent
// works on), and two pull requests with no sub-ticket that keep their cards. The frame holds the real list (ReviewsList)
// over an answer made here. ?lang=fr shows French, ?theme=light the light theme, ?w= the panel's width (640 by default),
// ?h= its height, ?fold=yours,ready folds those sections, ?unread=1 makes GitHub's answer on the sub-tickets fail, so the
// pull requests show as they always did.

import { AgentStates } from "../../moltenterm-shell/agent-state-store";
import { I18nModel } from "../../moltenterm-shell/i18n/i18n";
import { ReviewsAnswers } from "../../moltenterm-shell/reviews/reviews-client";
import type { ReviewCheck, ReviewPr, ReviewsAnswer } from "../../moltenterm-shell/reviews/reviews-model";
import { ReviewsFolds } from "../../moltenterm-shell/reviews/reviews-order-store";
import { OwnersFilter } from "../../moltenterm-shell/reviews/reviews-owners-filter";
import { UpcomingAnswers } from "../../moltenterm-shell/reviews/reviews-upcoming-client";
import { ReviewsList } from "../../moltenterm-shell/reviews/reviews-view";

import "../../moltenterm-shell/molten-button.css";
import "../../moltenterm-shell/moltenterm-shell.css";
import "../../moltenterm-shell/suite/button.css";

const params = new URLSearchParams(globalThis.location?.search);
const language = params.get("lang");
if (language) {
    I18nModel.getInstance().setLanguageSetting(language);
}
if (params.get("theme") === "light") {
    globalThis.document?.documentElement.classList.add("mt-light", "df-light");
}
const french = language === "fr";
const text = (en: string, fr: string) => (french ? fr : en);
const width = Number(params.get("w")) || 640;
const height = Number(params.get("h")) || 1400;

const Dir = "/atelier";
const Minute = 60_000;
const Hour = 60 * Minute;
const Now = Date.now();
const Issues = "https://github.com/exemple/atelier/issues";

const NineChecks: ReviewCheck[] = Array.from({ length: 9 }, (_, i) => ({
    name: `job ${i + 1}`,
    state: "success" as const,
}));

function pr(number: number, ticket: number, title: string, over: Partial<ReviewPr> = {}): ReviewPr {
    return {
        number,
        title,
        url: `https://github.com/exemple/atelier/pull/${number}`,
        branch: `feature/${ticket}-work`,
        base: "develop",
        headoid: `h${number}`.padEnd(40, "0"),
        baseoid: "b".repeat(40),
        createdat: new Date(Now - 6 * Hour).toISOString(),
        updatedat: new Date(Now - 2 * Hour).toISOString(),
        ticket,
        merge: "clean",
        ci: { state: "success", success: 9, failure: 0, pending: 0, checks: NineChecks },
        report: { state: "present" },
        unpublished: 0,
        threads: { read: true, unresolved: 0 },
        agents: [{ firstname: "Grace", agent: "codex", model: "gpt-5", effort: "medium" }],
        ...over,
    };
}

function sub(number: number, title: string) {
    return { number, title, url: `${Issues}/${number}`, state: "open" as const };
}

const Fonts = text("Fonts for the reader", "Polices pour le lecteur");
const Pdf = text("Export to PDF", "Exporter en PDF");

const answer: ReviewsAnswer = {
    dir: Dir,
    state: "ok",
    repo: "exemple/atelier",
    url: "https://github.com/exemple/atelier",
    target: "develop",
    githubat: Now,
    ready: [
        pr(403, 403, text("Offline drafts", "Brouillons hors ligne"), {
            branch: "feature/403-offline",
            tickettitle: text("Offline drafts", "Brouillons hors ligne"),
        }),
        pr(431, 430, text("Choose the font in the settings", "Choisir la police dans les réglages"), {
            branch: "feature/430-font-setting",
        }),
        pr(427, 426, text("Page layout", "Mise en page"), {
            branch: "feature/426-layout",
            threads: { read: true, unresolved: 1 },
        }),
        pr(415, 415, text("A faster search index", "Un index de recherche plus rapide"), {
            branch: "feature/415-index",
            tickettitle: text("A faster search index", "Un index de recherche plus rapide"),
        }),
    ],
    drafts: [
        pr(433, 432, text("Apply the font to the reader", "Appliquer la police au lecteur"), {
            branch: "feature/432-apply-font",
            draft: true,
        }),
    ],
    merged: [
        {
            number: 429,
            ticket: 428,
            title: text("Read the system fonts", "Lire les polices du système"),
            url: "https://github.com/exemple/atelier/pull/429",
            branch: "feature/428-system-fonts",
            base: "develop",
            mergedat: new Date(Now - 3 * Hour).toISOString(),
            ships: "next",
        },
    ],
    ticketparts:
        params.get("unread") === "1"
            ? []
            : [
                  {
                      number: 420,
                      title: Fonts,
                      url: `${Issues}/420`,
                      state: "open",
                      type: "sf-story",
                      parts: [
                          sub(428, text("Read the system fonts", "Lire les polices du système")),
                          sub(430, text("Choose the font in the settings", "Choisir la police dans les réglages")),
                          sub(432, text("Apply the font to the reader", "Appliquer la police au lecteur")),
                          sub(434, text("Import a font", "Importer une police")),
                      ],
                  },
                  {
                      number: 418,
                      title: Pdf,
                      url: `${Issues}/418`,
                      state: "open",
                      type: "sf-story",
                      parts: [
                          sub(426, text("Page layout", "Mise en page")),
                          sub(435, text("Footers", "Pieds de page")),
                      ],
                  },
              ],
    partsread: params.get("unread") !== "1",
} as ReviewsAnswer;

function seed() {
    const panels = [
        { blockid: "grace-fonts", branch: "feature/432-apply-font", minutes: 12 },
        { blockid: "grace-footers", branch: "feature/435-footers", minutes: 25 },
        { blockid: "grace-index", branch: "feature/415-index", minutes: 8 },
    ];
    AgentStates.getInstance().apply(
        panels.map((p) => ({
            blockid: p.blockid,
            agent: "codex",
            agentname: "Codex",
            firstname: "Grace",
            state: "working" as const,
            since: Now - p.minutes * Minute,
            started: Now - (p.minutes + 30) * Minute,
            model: "gpt-5",
            modelname: "gpt",
            effort: "medium",
            version: 1,
        }))
    );
    const panel = (p: (typeof panels)[number]) => ({
        branch: p.branch,
        worktree: `/w/${p.blockid}`,
        kind: "panel" as const,
        blockid: p.blockid,
        agent: "codex",
        firstname: "Grace",
        started: Now - p.minutes * Minute,
    });
    UpcomingAnswers.getInstance().store({
        dir: Dir,
        target: "develop",
        branches: [
            {
                branch: "feature/435-footers",
                ticket: 435,
                ahead: 2,
                commitat: Now - 10 * Minute,
                title: text("Footers", "Pieds de page"),
            },
            {
                branch: "feature/434-import-font",
                ticket: 434,
                ahead: 0,
                commitat: Now - 30 * Hour,
                title: text("Import a font", "Importer une police"),
            },
            {
                branch: "feature/440-spell-check",
                ticket: 440,
                ahead: 1,
                commitat: Now - 5 * Hour,
                title: text("Spell check", "Correcteur orthographique"),
            },
        ],
        agents: panels.map(panel),
        at: Now,
    });
}

for (const turn of (params.get("fold") ?? "").split(",").filter(Boolean)) {
    ReviewsFolds.getInstance().set(turn as never, false);
}
seed();
ReviewsAnswers.getInstance().store(answer);

const filter = new OwnersFilter("preview-reviews-tickets");

export function ReviewsTicketsPreview() {
    return (
        <div className="flex flex-col gap-6 p-4" data-testid="reviews-tickets-preview">
            <div
                className="flex flex-col overflow-hidden rounded-6 border border-border bg-[var(--mt-surface-1)]"
                style={{ width, height }}
                data-testid="reviews-tickets-frame"
            >
                <div className="flex h-8 items-center gap-2 border-b border-border px-2.5 text-12 text-secondary">
                    <b className="font-medium text-primary">{text("Integration", "Intégration")}</b>
                    <span className="text-muted">· atelier</span>
                </div>
                <ReviewsList dir={Dir} answer={answer} blockId="preview-reviews-tickets" filter={filter} />
            </div>
        </div>
    );
}
