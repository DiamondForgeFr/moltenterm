// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The window a click on a pull request's row opens (FR-REV-040) on invented data: the product's own list (ReviewsList) over an
// answer made here, with the window opened on the pull request ?open= names, so the row's state, the place of the pull
// request in its ticket and Epic, and the explanation are the product's own. ?open=3086 an agent that stopped, a ticket in
// five parts under an Epic; 3090 a sub-ticket whose CI failed; 3095 an agent at work; 3105 no ticket; 3115 long titles.
// 3116 is for two tickets and closes one of them; 3120 is for a sub-ticket that stays open, under its ticket and its Epic, and
// closes another ticket. 3100 (a ticket alone) and 3110 (two tickets, both closed) are ready to
// merge: a click on their row opens the Validate window, and ?open= opens the explanation window on them for a look. ?lang=fr shows French, ?theme=light the light theme, ?w= the
// panel's width and ?h= its height (the window follows the viewport), ?written=0 an explanation not written yet, and
// ?click=1 opens nothing: the row is clicked by hand, as a developer would.

import { TabRpcClient } from "@/app/store/wshrpcutil";
import { useAtomValue } from "jotai";
import { useEffect } from "react";
import { AgentStates } from "../../moltenterm-shell/agent-state-store";
import { I18nModel } from "../../moltenterm-shell/i18n/i18n";
import type { ExplainFacts, ExplainParent, ExplainTicket } from "../../moltenterm-shell/review/review-explain-facts";
import { ValidateSheet } from "../../moltenterm-shell/review/review-validate";
import { ReviewsAnswers } from "../../moltenterm-shell/reviews/reviews-client";
import type { ReviewMergedPr } from "../../moltenterm-shell/reviews/reviews-merged-model";
import type { ReviewCheck, ReviewPr, ReviewsAnswer } from "../../moltenterm-shell/reviews/reviews-model";
import { OwnersFilter } from "../../moltenterm-shell/reviews/reviews-owners-filter";
import { ReviewsModel } from "../../moltenterm-shell/reviews/reviews-store";
import { UpcomingAnswers } from "../../moltenterm-shell/reviews/reviews-upcoming-client";
import { ReviewsList } from "../../moltenterm-shell/reviews/reviews-view";
import { installPreviewRpc } from "../mock/preview-rpc";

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
const height = Number(params.get("h")) || 900;
const Open = Number(params.get("open")) || 3086;
const Written = params.get("written") !== "0";

const Dir = "/atelier";
const Repo = "exemple/atelier";
const BlockId = "preview-explanation-window";
const Minute = 60_000;
const Hour = 60 * Minute;
const Now = Date.now();
const Issues = `https://github.com/${Repo}/issues`;
const Head = "a".repeat(40);

const Green: ReviewCheck[] = [
    { name: "Backend", state: "success" },
    { name: "Build", state: "success" },
    { name: "Lint", state: "success" },
];

function pr(number: number, ticket: number | undefined, title: string, over: Partial<ReviewPr> = {}): ReviewPr {
    return {
        number,
        title,
        url: `https://github.com/${Repo}/pull/${number}`,
        branch: ticket ? `feature/${ticket}-work` : "deps/postcss",
        base: "develop",
        headoid: `${number}`.padEnd(40, "a"),
        baseoid: "b".repeat(40),
        createdat: new Date(Now - 6 * Hour).toISOString(),
        updatedat: new Date(Now - 2 * Hour).toISOString(),
        ticket,
        merge: "clean",
        ci: { state: "success", success: 3, failure: 0, pending: 0, checks: Green },
        report: { state: "present" },
        unpublished: 0,
        threads: { read: true, unresolved: 0 },
        ...over,
    };
}

function merged(number: number, ticket: number, title: string): ReviewMergedPr {
    return {
        number,
        ticket,
        title,
        url: `https://github.com/${Repo}/pull/${number}`,
        branch: `feature/${ticket}-part-${number}`,
        base: "develop",
        mergedat: new Date(Now - (number - 3000) * Hour).toISOString(),
        ships: "next",
    };
}

const Titles = {
    logo: text("Put the logo on the PDF", "Mettre le logo sur le PDF"),
    logoTicket: text("Invoices carry the company logo", "Les factures portent le logo de l'entreprise"),
    exports: text("Encrypt the exported files", "Chiffrer les fichiers exportés"),
    exportsParent: text("Secure the exports", "Sécuriser les exports"),
    reader: text("A dark mode for the reader", "Un mode sombre pour le lecteur"),
    totals: text("Round the invoice totals the right way", "Arrondir les totaux de facture dans le bon sens"),
    deps: text("Bump postcss from 8.5.1 to 8.5.4", "Mettre à jour postcss de 8.5.1 à 8.5.4"),
    dates: text("Dates follow the language", "Les dates suivent la langue"),
    hours: text("Hours are the same on each screen", "Les heures sont les mêmes sur chaque écran"),
    key: text("Ask for the key", "Demander la clé"),
    mask: text("Hide the key in the logs", "Masquer la clé dans les journaux"),
    long: text(
        "Let the person who exports an invoice to PDF choose, in the settings of each company they work for, the logo that is drawn at the top of every page",
        "Laisser la personne qui exporte une facture en PDF choisir, dans les réglages de chaque entreprise pour laquelle elle travaille, le logo dessiné en haut de chaque page"
    ),
};

const LongPr = text(
    "Draw the company logo chosen in the settings at the top of every page of the exported PDF, keep its ratio and read it once",
    "Dessiner le logo choisi dans les réglages en haut de chaque page du PDF exporté, garder son ratio et ne le lire qu'une fois"
);

const failing = {
    merge: "failing" as const,
    ci: {
        state: "failure" as const,
        success: 2,
        failure: 1,
        pending: 0,
        checks: [{ name: "Backend", state: "failure" as const, runid: 3, jobid: 7 }, Green[1], Green[2]],
    },
};

const Agent = (firstname: string) => ({ firstname, agent: "claude", model: "claude-opus-5-5", effort: "high" });

const answer: ReviewsAnswer = {
    dir: Dir,
    state: "ok",
    repo: Repo,
    url: `https://github.com/${Repo}`,
    target: "develop",
    githubat: Now,
    ready: [
        pr(3090, 3071, Titles.exports, { ...failing, branch: "feature/3071-encrypt" }),
        pr(3100, 3099, Titles.totals, { branch: "fix/3099-totals", ticketcloses: "yes", agents: [Agent("Grace")] }),
        pr(3105, undefined, Titles.deps, { ...failing, branch: "deps/postcss", author: "dependabot" }),
        pr(3110, 3111, Titles.dates, { branch: "fix/3111-dates", ticketcloses: "yes" }),
        pr(3115, 3114, LongPr, { ...failing, branch: "feature/3114-long", tickettitle: Titles.long }),
        pr(3116, 3117, Titles.dates, { ...failing, branch: "fix/3117-dates", ticketcloses: "yes" }),
        pr(3120, 3072, Titles.key, { ...failing, branch: "feature/3072-key", ticketcloses: "no" }),
    ],
    drafts: [
        pr(3086, 3069, Titles.logo, {
            draft: true,
            branch: "feature/3069-logo",
            tickettitle: Titles.logoTicket,
            ticketcloses: "no",
            agents: [Agent("Augustin")],
        }),
        pr(3087, 3069, text("Put the logo in the footer", "Mettre le logo dans le pied de page"), {
            draft: true,
            branch: "feature/3069-footer",
            tickettitle: Titles.logoTicket,
            ticketcloses: "no",
        }),
        pr(3095, 3096, Titles.reader, {
            draft: true,
            branch: "feature/3096-dark",
            agents: [Agent("Grace")],
            ticketcloses: "yes",
        }),
    ],
    merged: [
        merged(3080, 3069, text("Read the logo setting", "Lire le réglage du logo")),
        merged(3081, 3069, text("Upload the logo", "Téléverser le logo")),
        merged(3082, 3069, text("Keep the logo ratio", "Garder le ratio du logo")),
    ],
    ticketparts: [
        {
            number: 3060,
            title: Titles.exportsParent,
            url: `${Issues}/3060`,
            state: "open",
            type: "sf-story",
            parts: [
                {
                    number: 3070,
                    title: text("Choose the cipher", "Choisir le chiffrement"),
                    url: `${Issues}/3070`,
                    state: "closed",
                },
                { number: 3071, title: Titles.exports, url: `${Issues}/3071`, state: "open" },
                { number: 3072, title: Titles.key, url: `${Issues}/3072`, state: "open" },
            ],
        },
    ],
    partsread: true,
} as ReviewsAnswer;

const Epic: ExplainParent = {
    number: 3067,
    title: text("Invoices for customers", "Des factures pour les clients"),
    url: `${Issues}/3067`,
    state: "open",
    type: "sf-epic",
    parts: [],
    counts: { done: 2, total: 6 },
};

function ticket(number: number, title: string, type: string, over: Partial<ExplainTicket> = {}): ExplainTicket {
    return {
        number,
        title,
        url: `${Issues}/${number}`,
        body: text(
            "Customers want the exported invoices to carry the company's image: the logo chosen in the settings, placed at the top of every page.",
            "Les clients veulent que les factures exportées portent l'image de l'entreprise : le logo choisi dans les réglages, placé en haut de chaque page."
        ),
        state: "open",
        type,
        closes: true,
        ...over,
    };
}

const Top = [
    { path: "server/invoices/invoice-pdf.ts", additions: 64, deletions: 12 },
    { path: "server/invoices/template.html", additions: 38, deletions: 4 },
    { path: "server/settings/logo-upload.ts", additions: 30, deletions: 0 },
];

function facts(
    number: number,
    tickets: ExplainTicket[],
    closing: number[],
    over: Partial<ExplainFacts> = {}
): ExplainFacts {
    const listed = [...answer.ready, ...answer.drafts].find((p) => p.number === number);
    return {
        number,
        title: listed?.title ?? "",
        state: "open",
        headoid: listed?.headoid ?? Head,
        headref: listed?.branch ?? "feature/x",
        baseref: "develop",
        files: 9,
        additions: 184,
        deletions: 31,
        top: Top,
        closing,
        ticket: tickets[0]?.number,
        tickets,
        ticketsread: true,
        ...over,
    };
}

const Facts: Record<number, ExplainFacts> = {
    3086: facts(3086, [ticket(3069, Titles.logoTicket, "sf-story", { closes: false, parent: Epic })], []),
    3087: facts(3087, [ticket(3069, Titles.logoTicket, "sf-story", { closes: false, parent: Epic })], []),
    3090: facts(
        3090,
        [
            ticket(3071, Titles.exports, "sf-task", {
                parent: {
                    number: 3060,
                    title: Titles.exportsParent,
                    url: `${Issues}/3060`,
                    state: "open",
                    type: "sf-story",
                    parts: [],
                    counts: { done: 1, total: 3 },
                },
            }),
        ],
        [3071]
    ),
    3095: facts(3095, [ticket(3096, Titles.reader, "sf-story")], [3096]),
    3100: facts(3100, [ticket(3099, Titles.totals, "sf-issue")], [3099]),
    3105: facts(3105, [], [], { ticket: undefined }),
    3110: facts(3110, [ticket(3111, Titles.dates, "sf-issue"), ticket(3112, Titles.hours, "sf-issue")], [3111, 3112]),
    3115: facts(3115, [ticket(3114, Titles.long, "sf-story", { parent: Epic })], [3114], { title: LongPr }),
    3116: facts(
        3116,
        [ticket(3117, Titles.dates, "sf-issue"), ticket(3118, Titles.hours, "sf-issue", { closes: false })],
        [3117]
    ),
    3120: facts(
        3120,
        [
            ticket(3072, Titles.key, "sf-task", {
                closes: false,
                parent: {
                    number: 3060,
                    title: Titles.exportsParent,
                    url: `${Issues}/3060`,
                    state: "open",
                    type: "sf-story",
                    parts: [],
                    counts: { done: 1, total: 3 },
                    parent: Epic,
                },
            }),
            ticket(3119, Titles.mask, "sf-issue"),
        ],
        [3119],
        { ticket: 3072 }
    ),
};

const LogoText = {
    title: text("Your logo shows on the exported invoices", "Votre logo s'affiche sur les factures exportées"),
    goal: text(
        "Give the invoices your customers receive the image of your company, with the logo you chose in the settings.",
        "Donner aux factures que reçoivent vos clients l'image de votre entreprise, avec le logo choisi dans les réglages."
    ),
    done: text(
        "The logo is read once, kept at its ratio and placed at the top of every page of the exported PDF.",
        "Le logo est lu une fois, gardé à son ratio et placé en haut de chaque page du PDF exporté."
    ),
    tech: {
        approach: text(
            "The logo is read once from the settings and drawn by the template.",
            "Le logo est lu une fois dans les réglages et dessiné par le modèle."
        ),
        tests: text(
            "3 tests added: no logo, a tall logo, a wide logo.",
            "3 tests ajoutés : sans logo, logo haut, logo large."
        ),
    },
};

// What the coding agent wrote for each pull request; one with no entry has none yet, and the window shows its ticket's text.
const AgentText: Record<number, typeof LogoText> = {
    3086: LogoText,
    3087: LogoText,
    3115: LogoText,
    3095: {
        title: text("The reader has a dark mode", "Le lecteur a un mode sombre"),
        goal: text(
            "Let people read at night without being dazzled, with the colours of the reader following their choice.",
            "Permettre de lire la nuit sans être ébloui, les couleurs du lecteur suivant le choix de la personne."
        ),
        done: text(
            "The reader reads the theme chosen in the settings and draws its pages with it.",
            "Le lecteur lit le thème choisi dans les réglages et dessine ses pages avec."
        ),
        tech: LogoText.tech,
    },
    3100: {
        title: text("Invoice totals are rounded the right way", "Les totaux de facture sont arrondis dans le bon sens"),
        goal: text(
            "Stop a total from being one cent off from the sum of its lines.",
            "Qu'un total ne soit plus faux d'un centime par rapport à la somme de ses lignes."
        ),
        done: text(
            "Each line is rounded once, and the total is the sum of the rounded lines.",
            "Chaque ligne est arrondie une fois, et le total est la somme des lignes arrondies."
        ),
        tech: LogoText.tech,
    },
    3110: {
        title: text("Dates follow the language", "Les dates suivent la langue"),
        goal: text(
            "Show every date the way the person reading it writes it.",
            "Afficher chaque date comme la personne qui la lit l'écrit."
        ),
        done: text(
            "Dates are drawn by one function that reads the interface's language.",
            "Les dates sont dessinées par une seule fonction qui lit la langue de l'interface."
        ),
        tech: LogoText.tech,
    },
};

function explanationOf(number: number): Record<string, unknown> {
    const lang = language ?? "en";
    const written = AgentText[number];
    if (!Written || number === 3090) {
        return { state: "writing", lang };
    }
    if (written == null) {
        return { state: "none", lang };
    }
    return { state: "ready", lang, head: Facts[number]?.headoid ?? Head, ...written };
}

installPreviewRpc("preview:explanation-window");
TabRpcClient.wshRpcCall = ((command: string, data: { number?: number }) => {
    if (command === "moltenreviewexplainfacts") {
        return Promise.resolve(Facts[data.number] ?? null);
    }
    if (command === "moltenprexplainget") {
        return Promise.resolve(explanationOf(data.number));
    }
    return Promise.resolve(null);
}) as typeof TabRpcClient.wshRpcCall;

function seed() {
    AgentStates.getInstance().apply([
        {
            blockid: "augustin",
            agent: "claude",
            agentname: "Claude Code",
            firstname: "Augustin",
            state: "done",
            since: Now - 20 * Minute,
            started: Now - 90 * Minute,
            model: "claude-opus-5-5",
            modelname: "opus",
            effort: "high",
            version: 1,
        },
        {
            blockid: "grace",
            agent: "claude",
            agentname: "Claude Code",
            firstname: "Grace",
            state: "working",
            since: Now - 4 * Minute,
            started: Now - 40 * Minute,
            model: "claude-opus-5-5",
            modelname: "opus",
            effort: "high",
            version: 1,
        },
    ]);
    UpcomingAnswers.getInstance().store({
        dir: Dir,
        target: "develop",
        humantesting: "no",
        branches: [],
        agents: [
            {
                branch: "feature/3096-dark",
                worktree: "/w/grace",
                kind: "panel" as const,
                blockid: "grace",
                agent: "claude",
                firstname: "Grace",
                started: Now - 40 * Minute,
            },
            {
                branch: "feature/3069-logo",
                worktree: "/w/augustin",
                kind: "panel" as const,
                blockid: "augustin",
                agent: "claude",
                firstname: "Augustin",
                started: Now - 90 * Minute,
            },
        ],
        at: Now,
    });
}

seed();
ReviewsAnswers.getInstance().store(answer);

const filter = new OwnersFilter(BlockId);

// The panel mounts the Validate sheet beside its list (reviews-view.tsx); a pull request ready to merge opens it.
function ValidateHost() {
    const sheet = useAtomValue(ReviewsModel.getInstance().validateSheetAtom);
    return sheet == null ? null : <ValidateSheet model={sheet.model} />;
}

export function ExplanationWindowPreview() {
    useEffect(() => {
        const listed = [...answer.ready, ...answer.drafts].find((p) => p.number === Open);
        if (listed == null || params.get("click") === "1") {
            return;
        }
        const timer = setTimeout(() => ReviewsModel.getInstance().openExplanation(Dir, listed, Repo, BlockId), 150);
        return () => {
            clearTimeout(timer);
            ReviewsModel.getInstance().closeExplanation();
        };
    }, []);
    return (
        <div className="flex flex-col gap-6 p-4" data-testid="explanation-window-preview">
            <div
                className="flex flex-col overflow-hidden rounded-6 border border-border bg-[var(--mt-surface-1)]"
                style={{ width, height }}
                data-testid="explanation-window-frame"
            >
                <div className="flex h-8 items-center gap-2 border-b border-border px-2.5 text-12 text-secondary">
                    <b className="font-medium text-primary">{text("Integration", "Intégration")}</b>
                    <span className="text-muted">· atelier</span>
                </div>
                <ReviewsList dir={Dir} answer={answer} blockId={BlockId} filter={filter} />
            </div>
            <ValidateHost />
        </div>
    );
}
