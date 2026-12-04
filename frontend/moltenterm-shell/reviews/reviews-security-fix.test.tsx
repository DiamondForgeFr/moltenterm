// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The security fix block (FR-REV-036 AC17, #2591), each step of the validated mockup of #2511: the first-time ask, the fix
// at work, ready to merge, after the merge; and the steps a fix has besides. What each says, which button it has, and that
// the orange one is there only while the developer is needed.

import { renderToStaticMarkup } from "react-dom/server";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { I18nModel } from "../i18n/i18n";
import { openWebLink } from "../open-web-link";
import { when } from "../time-format";
import type { ReviewPr, ReviewsAnswer } from "./reviews-model";
import { MergeQueueBlock } from "./reviews-queue";
import type { MergeQueue } from "./reviews-queue-model";
import { DependencyList, openAdvisory, SecurityFixBlock } from "./reviews-security-fix";
import type { SecurityAdvisory, SecurityBlock } from "./reviews-security-model";
import { securityDependencyGroups } from "./security-advisory-groups";
import type { SecurityFix, SecurityFixState, SecurityUnblocked } from "./security-fix-model";
import { securityFixBlockViews } from "./security-fix-panel-model";

vi.mock("../open-web-link", () => ({ openWebLink: vi.fn(async () => true) }));

const Scan = "Dependency security / Scan dependencies";
const Now = Date.UTC(2026, 10, 28, 12, 0);

const Block: SecurityBlock = {
    fingerprint: "aaaa",
    check: Scan,
    origin: "declared",
    source: "report",
    advisories: [
        { id: "GO-2026-9101", ecosystem: "Go", package: "go.exemple.io/telemetrie", version: "1.4.0", fixed: "1.7.0" },
        {
            id: "GO-2026-9102",
            ecosystem: "Go",
            package: "github.com/exemple/websocket",
            version: "1.5.3",
            fixed: "1.5.4",
        },
        { id: "GHSA-xxxx-0000-yyyy", ecosystem: "npm", package: "exemple-parser", version: "2.1.0", fixed: "2.1.3" },
    ],
    trunkfailing: true,
    shared: true,
    prs: [
        { number: 4102, checks: [Scan], shared: true, reasons: ["trunk"] },
        { number: 4105, checks: [Scan], shared: true, reasons: ["trunk"] },
        { number: 4107, checks: [Scan], shared: true, reasons: ["trunk"] },
    ],
};

// The ticket's case: 17 advisories on one package, one update. Ids, summaries and dates are invented.
const TarAdvisories: SecurityAdvisory[] = Array.from({ length: 17 }, (_, i) => {
    const id = `GHSA-aaaa-bbbb-${i.toString(36).padStart(4, "0")}`;
    return {
        id,
        ecosystem: "npm",
        package: "tar",
        version: "7.5.22",
        fixed: i === 3 ? "7.5.24" : "7.5.23",
        severity: i < 3 ? "high" : i < 10 ? "moderate" : "low",
        summary: `Crafted entry number ${i} writes outside the folder`,
        published: `2026-11-${String(24 - i).padStart(2, "0")}`,
        surface: "shipped-runtime",
    };
});

const TarBlock: SecurityBlock = { ...Block, advisories: TarAdvisories };

function pr(number: number, extra: Partial<ReviewPr> = {}): ReviewPr {
    return {
        number,
        title: `PR ${number}`,
        url: `https://github.com/acme/shop/pull/${number}`,
        branch: `fix/${number}-avis`,
        base: "develop",
        createdat: "",
        updatedat: "",
        merge: "clean",
        ci: { state: "success", success: 3, failure: 0, pending: 0, checks: [] },
        unpublished: 0,
        ...extra,
    } as ReviewPr;
}

function fix(state: SecurityFixState, over: Partial<SecurityFix> = {}): SecurityFix {
    return {
        fingerprint: "aaaa",
        ids: Block.advisories.map((a) => a.id),
        dir: "/p",
        state,
        trunk: "develop",
        startedat: Now - 6 * 60_000,
        updatedat: Now - 1000,
        ...over,
    };
}

function answer(fixes: SecurityFix[], over: Partial<ReviewsAnswer> = {}): ReviewsAnswer {
    return {
        dir: "/p",
        ready: [
            pr(4102, { securityblock: "aaaa" }),
            pr(4105, { securityblock: "aaaa" }),
            pr(4107, { securityblock: "aaaa" }),
        ],
        drafts: [],
        securityblocks: [Block],
        securityfixes: fixes,
        ...over,
    } as ReviewsAnswer;
}

function html(a: ReviewsAnswer, consent: "unasked" | "off" | "on" = "unasked", index = 0): string {
    const view = securityFixBlockViews(a, consent, Now)[index];
    return renderToStaticMarkup(
        <SecurityFixBlock
            view={view}
            answer={a}
            dir="/p"
            repo="acme/shop"
            trunk="develop"
            now={Now}
            onGoToCard={() => {}}
            onValidate={() => {}}
            onAssistedReview={() => {}}
            onLater={() => {}}
            onDismiss={() => {}}
        />
    );
}

function text(markup: string): string {
    return markup
        .replace(/<[^>]*>/g, " ")
        .replace(/&#x27;/g, "'")
        .replace(/&amp;/g, "&")
        .replace(/\s+/g, " ")
        .trim();
}

function molten(markup: string): number {
    return (markup.match(/molten-btn\b(?!-)/g) ?? []).length;
}

function buttons(markup: string): string[] {
    return [...markup.matchAll(/data-testid="reviews-security-fix-([a-z]+)"/g)].map((m) => m[1]);
}

describe("the security fix block, in English", () => {
    let locale: string;
    beforeAll(() => {
        locale = I18nModel.getInstance().getLocale();
        I18nModel.getInstance().setLanguageSetting("en");
    });
    afterAll(() => I18nModel.getInstance().setLanguageSetting(locale));

    describe("step 1: the first time, asked once", () => {
        const first = html(answer([]));

        it("says the alert, the scan and the pull requests it blocks, with the advisories", () => {
            expect(first).toContain('data-step="ask"');
            const body = text(first);
            expect(body).toContain("A security alert blocks 3 pull requests");
            expect(body).toContain(
                "The dependency scan (Dependency security / Scan dependencies) fails on develop and on #4102, #4105, #4107."
            );
            expect(body).toContain("none of these pull requests brought them");
            expect(body).toContain("3 dependencies to update · 3 advisories");
            expect(body).toContain("go.exemple.io/telemetrie 1.4.0 → 1.7.0");
            expect(body).toContain("npm · exemple-parser 2.1.0 → 2.1.3");
        });

        it("has the three buttons, the first is the panel's one orange action", () => {
            const body = text(first);
            expect(body).toContain("Launch the fix");
            expect(body).toContain("Launch it on its own each time");
            expect(body).toContain("Later");
            expect(buttons(first).filter((b) => ["launch", "always", "later"].includes(b))).toEqual([
                "launch",
                "always",
                "later",
            ]);
            expect(molten(first)).toBe(1);
            expect(first).toMatch(/data-testid="reviews-security-fix-launch"[^>]*data-molten="true"/);
            expect(first).toContain('data-filled="true"');
            expect(body).toContain("Asked once; you can change it in Settings › Agents.");
        });

        it("offers only the launch once he answered: nothing is asked again", () => {
            const answered = html(answer([]), "off");
            expect(buttons(answered).filter((b) => ["launch", "always", "later"].includes(b))).toEqual([
                "launch",
                "later",
            ]);
            expect(text(answered)).toContain("MoltenTerm starts the fix only when you ask.");
            expect(text(answered)).not.toContain("Asked once");
        });

        it("says, with the consent on, why this alert is not launched on its own", () => {
            const allowed = text(html(answer([]), "on"));
            expect(allowed).toContain("this one waits for you");
            expect(allowed).not.toContain("starts the fix only when you ask");
        });

        it("says a red trunk with no pull request: the scan blocks the trunk", () => {
            const trunkOnly = answer([], { securityblocks: [{ ...Block, prs: [] }], ready: [] });
            const body = text(html(trunkOnly));
            expect(body).toContain("A security alert blocks develop");
            expect(body).toContain("fails on develop. These advisories are about dependencies develop already uses.");
        });

        it("says the alert when the failure is shared by other pull requests rather than the trunk", () => {
            const shared = answer([], { securityblocks: [{ ...Block, trunkfailing: false }] });
            expect(text(html(shared))).toContain("fails on #4102, #4105, #4107, and none of these pull requests");
        });

        it("says a single pull request in the singular", () => {
            const one = answer([], { securityblocks: [{ ...Block, prs: [Block.prs[0]] }] });
            expect(text(html(one))).toContain("A security alert blocks 1 pull request");
        });
    });

    describe("step 2: launched on its own, at work", () => {
        const working = fix("working", {
            pr: 4110,
            ticket: 4109,
            auto: true,
            agentname: "Lucie",
            agent: "claude",
            branch: "fix/4109-avis-dependances",
            resolution: "bump",
            blockid: "block-1",
        });
        const a = answer([working], { drafts: [pr(4110, { draft: true })] });
        const markup = html(a);

        it("says the fix is in progress with its ticket, who works and what they do", () => {
            expect(markup).toContain('data-step="working"');
            const body = text(markup);
            expect(body).toContain("Security fix in progress · ticket #4109");
            expect(body).toContain("3 dependencies to update on develop block #4102, #4105, #4107.");
            expect(body).toContain("Lucie raises the dependencies to the fixed versions, then runs the local CI.");
            expect(body).toContain("started on its own");
        });

        it("puts the 'started on its own' tag under the title in a narrow block, so it never squeezes the title (#2748)", () => {
            expect(markup).toMatch(/<section[^>]*class="@container\/sfb /);
            const slot = /<span class="([^"]*)" data-testid="reviews-security-fix-auto-slot"/.exec(markup)?.[1] ?? "";
            expect(slot).toContain("order-last");
            expect(slot).toContain("w-full");
            expect(slot).toContain("pl-[38px]");
            expect(slot).toContain("@[26rem]/sfb:order-none");
            expect(slot).toContain("@[26rem]/sfb:w-auto");
            expect(markup).toMatch(/class="flex flex-wrap items-start gap-x-2\.5 gap-y-1"/);
        });

        it("shows the dominoes where an agent works, and what it will unblock, each a link to its card", () => {
            expect(markup).toContain("df-domino-loader");
            expect(markup.match(/data-testid="reviews-security-fix-pr"/g)).toHaveLength(3);
            expect(text(markup)).toContain("Will unblock #4102 #4105 #4107");
        });

        it("has the agent's own line with the way to its terminal and Stop, and no orange button", () => {
            const bar = /data-testid="reviews-security-fix-agent"[\s\S]*$/.exec(markup)?.[0] ?? "";
            expect(text(bar)).toContain("Lucie");
            expect(text(bar)).toContain("fix/4109-avis-dependances");
            expect(text(bar)).toContain("working");
            expect(text(bar)).toContain("6 min");
            expect(buttons(markup)).toEqual(expect.arrayContaining(["go", "stop"]));
            expect(molten(markup)).toBe(0);
            expect(markup).not.toContain("data-filled");
        });

        it("says what the pull request's checks do while they run", () => {
            const ci = answer([working], {
                drafts: [
                    pr(4110, {
                        draft: true,
                        ci: {
                            state: "pending",
                            success: 0,
                            failure: 0,
                            pending: 2,
                            checks: [
                                { name: "a", state: "pending" },
                                { name: "b", state: "pending" },
                                { name: "c", state: "success" },
                            ],
                        },
                    }),
                ],
            });
            expect(text(html(ci))).toContain("CI 1/3");
        });

        it("says an applicability review instead of a bump when the agent found no fixed version", () => {
            const review = answer([{ ...working, resolution: "notapplicable" }]);
            expect(text(html(review))).toContain("records why these advisories do not apply here");
        });

        it("says a fix that was already on its way, followed, without Stop", () => {
            const external = answer([
                { ...working, external: true, auto: false, agentname: undefined, blockid: undefined },
            ]);
            const body = html(external);
            expect(text(body)).toContain("A fix was already on its way");
            expect(body).not.toContain("reviews-security-fix-stop");
            expect(body).not.toContain("reviews-security-fix-auto");
        });
    });

    describe("step 3: ready to merge", () => {
        const ready = fix("ready", {
            pr: 4110,
            ticket: 4109,
            prurl: "https://github.com/acme/shop/pull/4110",
            resolution: "bump",
        });
        const a = answer([ready], {
            ready: [
                ...answer([]).ready,
                pr(4110, {
                    ci: {
                        state: "success",
                        success: 14,
                        failure: 0,
                        pending: 0,
                        checks: [
                            ...Array.from({ length: 13 }, (_, i) => ({ name: `job ${i}`, state: "success" as const })),
                            { name: "AI testing / Local CI", state: "success" as const },
                        ],
                    },
                    report: { state: "present" },
                }),
            ],
        });
        const markup = html(a);

        it("says which merge unblocks which, and what the pull request holds", () => {
            expect(markup).toContain('data-step="ready"');
            const body = text(markup);
            expect(body).toContain("Merging #4110 unblocks #4102, #4105, #4107");
            expect(body).toContain(
                "Raises 3 dependencies to their fixed versions. CI 14/14, local CI passed, test report."
            );
            expect(body).toContain("3 dependencies raised · 3 advisories");
            expect(body).toContain("go.exemple.io/telemetrie 1.4.0 → 1.7.0");
        });

        it("has the molten Merge button, an assisted review and GitHub", () => {
            expect(text(markup)).toContain("Merge #4110…");
            expect(buttons(markup)).toEqual(expect.arrayContaining(["merge", "review", "github"]));
            expect(molten(markup)).toBe(1);
            expect(markup).toMatch(/data-testid="reviews-security-fix-merge"[^>]*data-molten="true"/);
            expect(text(markup)).toContain("Once it is merged, MoltenTerm brings #4102, #4105, #4107 onto develop");
        });

        it("says a review with its evidence instead of the versions when nothing applies", () => {
            const body = text(html(answer([{ ...ready, resolution: "notapplicable" }], { ready: a.ready })));
            expect(body).toContain("Records why these advisories do not apply here");
            expect(body).toContain("3 dependencies to review · 3 advisories");
            expect(body).toContain("not applicable here");
            expect(body).not.toContain("1.4.0 → 1.7.0");
        });

        it("raises each module to the fixed version of its installed line, or tells every one when it cannot tell", () => {
            const lines: SecurityBlock = {
                ...Block,
                advisories: [
                    {
                        id: "GO-2026-9101",
                        ecosystem: "Go",
                        package: "go.exemple.io/telemetrie",
                        version: "1.4.0",
                        fixed: "1.7.0",
                        fixes: ["1.7.0", "2.1.3"],
                    },
                    {
                        id: "GO-2026-9102",
                        ecosystem: "Go",
                        package: "github.com/exemple/websocket",
                        version: "main",
                        fixed: "1.5.4",
                        fixes: ["1.5.4", "2.0.1"],
                    },
                ],
            };
            const body = text(html(answer([ready], { ready: a.ready, securityblocks: [lines] })));
            expect(body).toContain("go.exemple.io/telemetrie 1.4.0 → 1.7.0");
            expect(body).not.toContain("1.7.0 / 2.1.3");
            expect(body).toContain("github.com/exemple/websocket main → 1.5.4 / 2.0.1");
        });

        it("has no Merge button when the list does not hold the pull request", () => {
            expect(html(answer([ready]))).not.toContain("reviews-security-fix-merge");
        });
    });

    describe("step 4: after the merge", () => {
        const merged = fix("merged", { pr: 4110, mergedat: Now - 60_000, unblocks: [4102, 4105, 4107] });
        const a = answer([merged], {
            securityblocks: [],
            ready: [
                pr(4102, { ci: { state: "pending", success: 9, failure: 0, pending: 5, checks: [] } }),
                pr(4105, { ci: { state: "pending", success: 9, failure: 0, pending: 5, checks: [] } }),
                pr(4107),
            ],
        });
        const markup = html(a);

        it("says the merge and how many pull requests it unblocked, dismissable", () => {
            expect(markup).toContain('data-step="merged"');
            expect(text(markup)).toContain("#4110 merged · 3 pull requests unblocked");
            expect(text(markup)).toContain(
                "The advisories are fixed on develop: the pull requests they blocked resume."
            );
            expect(buttons(markup)).toContain("hide");
            expect(molten(markup)).toBe(0);
        });

        it("has a row per pull request, with a mark that says it and its checks", () => {
            expect(markup.match(/data-testid="reviews-security-fix-after-row"/g)).toHaveLength(3);
            const rows = markup.split('data-testid="reviews-security-fix-after-row"').slice(1).map(text);
            expect(rows[0]).toContain("#4102 checks running");
            expect(rows[2]).toContain("#4107 checks passed");
            expect(markup).toContain('aria-label="Running"');
            expect(markup).toContain('aria-label="Ready"');
        });

        it("has no list of dependencies: the work is done", () => {
            expect(markup).not.toContain("reviews-security-fix-deps");
        });

        it("says, until the unblock step recorded anything, what the list says and that the pull requests resume", () => {
            expect(text(markup)).toContain("the pull requests they blocked resume");
            expect(text(markup)).not.toContain("is handed to");
        });
    });

    describe("step 4: what the unblock step did with each pull request (#2590)", () => {
        const checks = (state: "success" | "pending" | "failure") => ({
            state,
            success: state === "success" ? 4 : 3,
            failure: state === "failure" ? 1 : 0,
            pending: state === "pending" ? 1 : 0,
            checks: [],
        });
        const merged = (unblocked: SecurityUnblocked[], over: Partial<SecurityFix> = {}) =>
            fix("merged", {
                pr: 4110,
                mergedat: Now - 60_000,
                unblocks: unblocked.map((item) => item.pr),
                unblockedat: Now - 30_000,
                unblocked,
                ...over,
            });
        const rowsOf = (f: SecurityFix, list: ReviewPr[]) => {
            const markup = html(answer([f], { securityblocks: [], ready: list }));
            const rows = markup
                .split('data-testid="reviews-security-fix-after-row"')
                .slice(1)
                .map((row) => ({
                    text: text(row)
                        .replace(/^data-pr="\d+">\s*/, "")
                        .replace(/\s*<div[^>]*$/, ""),
                    mark: /aria-label="([^"]+)"/.exec(row)?.[1],
                    html: row,
                }));
            return { markup, rows };
        };

        it("words each outcome as the mockup does: updated with its checks, the rebase handed to the agent", () => {
            const { rows, markup } = rowsOf(
                merged([
                    { pr: 4102, outcome: "updated" },
                    { pr: 4105, outcome: "handed", agent: "Bastien" },
                    { pr: 4107, outcome: "updated" },
                ]),
                [
                    pr(4102, { ci: checks("pending") }),
                    pr(4105, { ci: checks("pending") }),
                    pr(4107, { ci: checks("success") }),
                ]
            );
            expect(rows.map((r) => [r.text, r.mark])).toEqual([
                ["#4102 brought onto develop · checks running", "Running"],
                ["#4105 Bastien was working on it: the rebase is handed to Bastien", "Running"],
                ["#4107 brought onto develop · checks passed", "Ready"],
            ]);
            expect(text(markup)).toContain("MoltenTerm brought the pull requests they blocked back up to date");
        });

        it("words the others: rerun, queued, waits, conflicts, left, gone, failed", () => {
            const { rows, markup } = rowsOf(
                merged([
                    { pr: 4101, outcome: "rerun" },
                    { pr: 4102, outcome: "queued", agent: "Bastien" },
                    { pr: 4103, outcome: "waits", agent: "Lucie" },
                    { pr: 4104, outcome: "waits" },
                    { pr: 4105, outcome: "conflicts" },
                    { pr: 4106, outcome: "left" },
                    { pr: 4107, outcome: "gone" },
                    { pr: 4108, outcome: "failed", detail: "gh said no" },
                    { pr: 4109, outcome: "handed" },
                ]),
                [4101, 4102, 4103, 4104, 4105, 4106, 4108, 4109].map((n) =>
                    pr(n, { ci: checks(n === 4101 ? "pending" : "success") })
                )
            );
            expect(rows.map((r) => [r.text, r.mark])).toEqual([
                ["#4101 already held the fix: checks started again · checks running", "Running"],
                ["#4102 Bastien is working on it: the rebase is handed over when the task in hand is done", "Waiting"],
                ["#4103 Lucie is working on it: left alone", "Waiting"],
                ["#4104 Someone is working on it: left alone", "Waiting"],
                ["#4105 conflicts with develop: ask for a rebase from its card", "Blocked"],
                ["#4106 none of its checks fails: left alone · checks passed", "Ready"],
                ["#4107 no longer open", "Waiting"],
                ["#4108 could not be brought onto the fixed trunk: yours to do · gh said no", "Blocked"],
                ["#4109 An agent was working on it: the rebase is handed to that agent", "Running"],
            ]);
            expect(text(markup)).toContain(
                "MoltenTerm brought back the pull requests it could: the rows say what is left"
            );
        });

        it("says its checks are about to start for a pull request that still shows the old failure", () => {
            const { rows } = rowsOf(merged([{ pr: 4102, outcome: "updated" }]), [
                pr(4102, { securityblock: "aaaa", ci: checks("failure") }),
            ]);
            expect(rows[0].text).toBe("#4102 brought onto develop · checks about to start");
            expect(rows[0].mark).toBe("Running");
        });

        it("says the step had nothing to bring back when it did nothing for any of them", () => {
            const { markup } = rowsOf(
                merged([
                    { pr: 4102, outcome: "conflicts" },
                    { pr: 4105, outcome: "left" },
                ]),
                [pr(4102, { ci: checks("failure") }), pr(4105, { ci: checks("success") })]
            );
            expect(text(markup)).toContain("MoltenTerm had no pull request to bring back: the rows say why");
        });

        it("shows the dominoes on the rows it has not told of yet while it works, and says so", () => {
            const working = merged([{ pr: 4102, outcome: "updated" }], {
                unblocking: true,
                unblockedat: undefined,
                unblocks: [4102, 4105],
            });
            const { rows, markup } = rowsOf(working, [pr(4102, { ci: checks("pending") }), pr(4105)]);
            expect(rows[0].text).toBe("#4102 brought onto develop · checks running");
            expect(rows[1].text).toBe("#4105 being brought back onto develop");
            expect(rows[1].html).toContain("df-domino-loader");
            expect(rows[0].html).not.toContain("df-domino-loader");
            expect(text(markup)).toContain("MoltenTerm is bringing the pull requests they blocked back up to date");
        });

        it("keeps the orange button away: the block is told, nothing is asked of the developer", () => {
            const { markup } = rowsOf(merged([{ pr: 4102, outcome: "conflicts" }]), [
                pr(4102, { ci: checks("failure") }),
            ]);
            expect(molten(markup)).toBe(0);
        });
    });

    describe("the steps a fix has besides", () => {
        it("waits for a place and says why, with Stop", () => {
            const markup = html(answer([fix("waiting", { reason: "machinebusy", ticket: 4109 })]));
            expect(markup).toContain('data-step="waiting"');
            expect(text(markup)).toContain("The security fix waits for a place · ticket #4109");
            expect(text(markup)).toContain("This computer is busy");
            expect(buttons(markup)).toContain("stop");
            expect(molten(markup)).toBe(0);
        });

        it("needs the developer: the agent's own line, the way to its terminal as the orange button", () => {
            const markup = html(
                answer([
                    fix("needsyou", {
                        reason: "outcome",
                        outcome: "no fixed version exists",
                        agentname: "Lucie",
                        ticket: 4109,
                        blockid: "block-1",
                    }),
                ])
            );
            expect(markup).toContain('data-step="needsyou"');
            expect(text(markup)).toContain("Lucie needs you on the security fix #4109");
            expect(text(markup)).toContain("no fixed version exists");
            expect(markup).toMatch(/data-testid="reviews-security-fix-go"[^>]*data-molten="true"/);
            expect(molten(markup)).toBe(1);
        });

        // #2819: a run with no sign of work is never "at work": it says so, and is relaunched or stopped.
        it("stalled: says the agent shows no sign of work, the relaunch is the orange button, Stop is there", () => {
            const markup = html(
                answer([
                    fix("needsyou", {
                        reason: "stalled",
                        outcome: "Claude Code showed no sign of work and opened no pull request.",
                        agentname: "Claude Code",
                        ticket: 4109,
                        blockid: "block-1",
                    }),
                ])
            );
            expect(markup).toContain('data-step="needsyou"');
            expect(text(markup)).toContain("The agent shows no sign of work and opened no pull request");
            expect(text(markup)).not.toContain("is working");
            expect(markup).toMatch(/data-testid="reviews-security-fix-relaunch"[^>]*data-molten="true"/);
            expect(buttons(markup)).toEqual(expect.arrayContaining(["relaunch", "go", "stop"]));
            expect(molten(markup)).toBe(1);
        });

        it("names the pull request that fixes the advisories already, which its Stop follows", () => {
            const markup = html(
                answer([fix("working", { fixedby: 4120, agentname: "Lucie", ticket: 4109, blockid: "block-1" })])
            );
            expect(text(markup)).toContain(
                "PR #4120 already fixes these advisories and merges first: Stop ends this run and follows it."
            );
            expect(buttons(markup)).toContain("stop");
        });

        describe("its pull request is a draft again", () => {
            const draftAgain = fix("needsyou", {
                pr: 4110,
                reason: "notready",
                readiedat: Now - 5000,
                readyconfirmed: true,
                outcome: "Its pull request #4110 is a draft again: mark it ready yourself when you want it merged.",
                ticket: 4109,
                blockid: "block-1",
            });
            const a = answer([draftAgain], { drafts: [pr(4110, { draft: true })] });

            it("is never called ready: no Merge button, no ready step", () => {
                const markup = html(a);
                expect(markup).toContain('data-step="needsyou"');
                expect(markup).not.toContain('data-step="ready"');
                expect(markup).not.toContain("reviews-security-fix-merge");
                expect(text(markup)).not.toContain("Merge #4110");
            });

            it("says it is a draft again and that marking it ready is the developer's, with the way to its card as the orange button", () => {
                const markup = html(a);
                expect(text(markup)).toContain("Its pull request #4110 is a draft again");
                expect(text(markup)).toContain("Mark it ready for review yourself when you want it merged");
                expect(markup).toMatch(/data-testid="reviews-security-fix-draft"[^>]*data-molten="true"/);
                expect(text(markup)).toContain("Go to #4110");
                expect(buttons(markup)).toEqual(expect.arrayContaining(["draft", "go", "stop"]));
                expect(molten(markup)).toBe(1);
            });

            it("does not say it of the other needs of the same reason: the terminal stays the orange button", () => {
                const failed = fix("needsyou", {
                    pr: 4110,
                    reason: "notready",
                    outcome: "The pull request could not be marked ready: gh said no",
                    blockid: "block-1",
                });
                const markup = html(answer([failed], { drafts: [pr(4110, { draft: true })] }));
                expect(text(markup)).toContain("The pull request could not be marked ready: gh said no");
                expect(markup).not.toContain("reviews-security-fix-draft");
                expect(markup).toMatch(/data-testid="reviews-security-fix-go"[^>]*data-molten="true"/);
            });
        });

        it("was stopped: says it is not started again on its own, and can be launched again, calmly", () => {
            const markup = html(answer([fix("stopped")]));
            expect(text(markup)).toContain("Security fix stopped");
            expect(text(markup)).toContain(
                "You stopped it: it is not started again on its own. 3 dependencies still block"
            );
            expect(text(markup)).toContain("Relaunch the fix");
            expect(molten(markup)).toBe(0);
        });

        it("failed: says why, and the relaunch is the orange button", () => {
            const markup = html(answer([fix("failed", { reason: "noagent" })]));
            expect(text(markup)).toContain("The security fix did not go through");
            expect(text(markup)).toContain("No supported coding agent is installed on this computer");
            expect(molten(markup)).toBe(1);
        });
    });

    it("draws the advisories that name no package as one row that is open, with their ids", () => {
        const bare = answer([], {
            securityblocks: [{ ...Block, advisories: [{ id: "GO-2026-9101" }, { id: "CVE-2026-1234" }] }],
        });
        const markup = html(bare);
        const body = text(markup);
        expect(body).toContain("1 dependency to update · 2 advisories");
        expect(body).toContain("Not identified");
        expect(body).toContain("2 advisories");
        expect(markup).toContain('aria-expanded="true"');
        expect(markup.match(/data-testid="reviews-security-fix-advisory"/g)).toHaveLength(2);
        expect(markup).toContain('data-url="https://pkg.go.dev/vuln/GO-2026-9101"');
        expect(markup).toContain('data-url="https://osv.dev/vulnerability/CVE-2026-1234"');
        expect(body).not.toContain("fixed version unknown");
    });

    describe("advisories by dependency (#2748)", () => {
        const working = fix("working", {
            pr: 4110,
            ticket: 4109,
            agentname: "Lucie",
            agent: "claude",
            branch: "fix/4109-tar",
            resolution: "bump",
            blockid: "block-1",
            ids: TarAdvisories.map((a) => a.id),
        });
        const tar = answer([working], { securityblocks: [TarBlock], drafts: [pr(4110, { draft: true })] });
        const folded = html(tar);
        const groups = securityDependencyGroups(TarAdvisories);
        // Every row open unless the call says otherwise; the click on a row is the block's own state, tested below.
        const listOf = (props: Partial<React.ComponentProps<typeof DependencyList>> = {}) =>
            renderToStaticMarkup(
                <DependencyList
                    groups={props.groups ?? groups}
                    advisoryCount={TarAdvisories.length}
                    mode="update"
                    open={new Set((props.groups ?? groups).map((g) => g.key))}
                    showAll={new Set()}
                    onToggle={() => {}}
                    onShowAll={() => {}}
                    {...props}
                />
            );
        const advisoryRows = (markup: string) => markup.split('data-testid="reviews-security-fix-advisory"').slice(1);

        afterEach(() => vi.mocked(openWebLink).mockClear());

        it("makes one row of 17 advisories on one package, folded, with its count, and no Module column", () => {
            expect(folded.match(/data-testid="reviews-security-fix-dep"/g)).toHaveLength(1);
            expect(folded).toContain('data-package="tar"');
            expect(folded).toContain('aria-expanded="false"');
            const body = text(folded);
            expect(body).toContain("1 dependency to update · 17 advisories");
            expect(body).toContain("17 advisories");
            expect(body).toContain("tar 7.5.22 → 7.5.24");
            expect(body).not.toContain("Module");
            expect(body).not.toContain("Advisory Module Version");
            expect(folded).not.toContain('data-testid="reviews-security-fix-advisory"');
        });

        it("counts dependencies in the sentences, not advisories", () => {
            expect(text(folded)).toContain("1 dependency to update on develop blocks #4102, #4105, #4107.");
            const ask = text(html(answer([], { securityblocks: [TarBlock] })));
            expect(ask).toContain("A security alert blocks 3 pull requests");
            expect(ask).toContain("1 dependency to update · 17 advisories");
            const stopped = text(
                html(answer([fix("stopped", { ids: TarAdvisories.map((a) => a.id) })], { securityblocks: [TarBlock] }))
            );
            expect(stopped).toContain("1 dependency still blocks #4102, #4105, #4107.");
        });

        it("says in the ready step that it raises one dependency, not 17", () => {
            const ready = fix("ready", { pr: 4110, resolution: "bump", ids: TarAdvisories.map((a) => a.id) });
            const body = text(
                html(answer([ready], { securityblocks: [TarBlock], ready: [...answer([]).ready, pr(4110)] }))
            );
            expect(body).toContain("Raises 1 dependency to its fixed version.");
            expect(body).not.toContain("Raises 17");
            expect(body).toContain("1 dependency raised · 17 advisories");
        });

        it("shows the severity and the reach of the dependency, and what it says when no fixed version is known", () => {
            const body = text(folded);
            expect(body).toContain("High");
            expect(body).toContain("Shipped app");
            const unknown = text(
                listOf({
                    groups: securityDependencyGroups([{ ...TarAdvisories[0], fixed: undefined, surface: "docs-only" }]),
                    advisoryCount: 1,
                    open: new Set(),
                })
            );
            expect(unknown).toContain("tar 7.5.22 · fixed version unknown");
            expect(unknown).toContain("Docs only");
        });

        it("draws an advisory with its link, its severity, its day and its summary once the row is open", () => {
            const markup = listOf();
            const rows = advisoryRows(markup);
            expect(rows).toHaveLength(6);
            const first = rows[0];
            expect(first).toContain(`data-id="${TarAdvisories[0].id}"`);
            expect(first).toContain(`data-url="https://github.com/advisories/${TarAdvisories[0].id}"`);
            expect(first).toContain('data-tip="Open the advisory on GitHub"');
            expect(text(first)).toContain(TarAdvisories[0].id);
            expect(text(first)).toContain("High");
            expect(text(first)).toContain(TarAdvisories[0].summary);
            expect(first).toContain(`data-tip="${TarAdvisories[0].summary}"`);
            const day = when("2026-11-24", "dayYear", { timeZone: "UTC" });
            expect(day).toBe("24 Nov 2026");
            expect(text(first)).toContain(day);
            expect(first).toContain('dateTime="2026-11-24"');
            expect(rows.map((row) => /data-id="([^"]+)"/.exec(row)?.[1])).toEqual(
                TarAdvisories.slice(0, 6).map((a) => a.id)
            );
        });

        it("draws no day, and no placeholder, for an advisory whose day is not known", () => {
            const bare = securityDependencyGroups([{ ...TarAdvisories[0], published: undefined }]);
            const markup = listOf({ groups: bare, advisoryCount: 1 });
            expect(markup).not.toContain("<time");
            expect(text(markup)).not.toMatch(/Published|—|n\/a|unknown date/i);
        });

        it("shows six advisories, then the button for the 11 others, which shows them all", () => {
            const closed = listOf();
            expect(text(closed)).toContain("Show the 11 others");
            expect(closed).toContain('data-testid="reviews-security-fix-advisories-more"');
            const all = listOf({ showAll: new Set(groups.map((g) => g.key)) });
            expect(advisoryRows(all)).toHaveLength(17);
            expect(all).not.toContain("reviews-security-fix-advisories-more");
            const few = securityDependencyGroups(TarAdvisories.slice(0, 6));
            const six = listOf({ groups: few, advisoryCount: 6 });
            expect(advisoryRows(six)).toHaveLength(6);
            expect(six).not.toContain("reviews-security-fix-advisories-more");
        });

        it("builds each link from the advisory's id, and has none for an npm advisory number", () => {
            const mixed = securityDependencyGroups([
                {
                    id: "GO-2026-9101",
                    ecosystem: "go",
                    package: "example.com/lib",
                    version: "1.0.0",
                    fixed: "1.0.1",
                    severity: "high",
                },
                {
                    id: "NPM-1099001",
                    ecosystem: "go",
                    package: "example.com/lib",
                    version: "1.0.0",
                    fixed: "1.0.1",
                    severity: "low",
                },
                {
                    id: "GHSA-aaaa-bbbb-cccc",
                    ecosystem: "go",
                    package: "example.com/lib",
                    version: "1.0.0",
                    fixed: "1.0.1",
                    severity: "low",
                    summary: "x https://evil.example/phish",
                },
            ]);
            const markup = listOf({ groups: mixed, advisoryCount: 3 });
            expect(markup).toContain('data-url="https://pkg.go.dev/vuln/GO-2026-9101"');
            expect(markup).toContain('data-tip="Open the advisory in the Go vulnerability database"');
            expect(markup).toContain('data-url="https://github.com/advisories/GHSA-aaaa-bbbb-cccc"');
            expect(markup.match(/data-testid="reviews-security-fix-advisory-link"/g)).toHaveLength(2);
            expect(markup).not.toContain('data-url="https://evil');
        });

        it("opens the advisory's page through the app's one way to open an address, and stops there", () => {
            const url = `https://github.com/advisories/${TarAdvisories[0].id}`;
            const click = { stopPropagation: vi.fn() };
            openAdvisory(url, click as unknown as React.SyntheticEvent);
            expect(click.stopPropagation).toHaveBeenCalledTimes(1);
            expect(openWebLink).toHaveBeenCalledTimes(1);
            expect(openWebLink).toHaveBeenCalledWith(url);
        });

        it("keeps the dependencies in order of severity, then reach, with the shipped app first", () => {
            const two = answer([], {
                securityblocks: [
                    {
                        ...Block,
                        advisories: [
                            {
                                id: "GHSA-aaaa-bbbb-0001",
                                ecosystem: "npm",
                                package: "markdown-it",
                                version: "14.1.0",
                                fixed: "14.1.1",
                                severity: "moderate",
                                surface: "docs-only",
                            },
                            ...TarAdvisories.slice(0, 3),
                        ],
                    },
                ],
            });
            const markup = html(two);
            expect([...markup.matchAll(/data-package="([^"]+)"/g)].map((m) => m[1])).toEqual(["tar", "markdown-it"]);
            expect(text(markup)).toContain("2 dependencies to update · 4 advisories");
            expect(text(markup)).toContain("Docs only");
        });

        it("folds and unfolds the row of a dependency with the keyboard's own button", () => {
            expect(folded).toMatch(/<button[^>]*type="button"[^>]*aria-expanded="false"/);
            const open = listOf();
            expect(open).toMatch(/<button[^>]*type="button"[^>]*aria-expanded="true"/);
        });

        it("names the ecosystem only when the set holds several", () => {
            expect(text(folded)).not.toContain("npm · tar");
            expect(text(html(answer([])))).toContain("npm · exemple-parser");
        });
    });

    it("holds the panel's one orange button: the merge queue's goes calm while the block needs the developer", () => {
        const queue: MergeQueue = {
            usable: true,
            steps: [
                { number: 1, rank: 1, rebase: false, wait: false, rebaseAfter: [], before: [] },
                { number: 2, rank: 2, rebase: false, wait: false, rebaseAfter: [], before: [] },
            ],
            outside: [],
            cost: 0,
            listCost: 0,
            uptodate: "notrequired",
        };
        const queueMarkup = (calm: boolean) =>
            renderToStaticMarkup(
                <MergeQueueBlock
                    queue={queue}
                    prs={[pr(1), pr(2)]}
                    base="develop"
                    status={null}
                    hot={[]}
                    canMerge
                    free
                    onChoose={() => {}}
                    onStep={() => {}}
                    onMerge={() => {}}
                    calm={calm}
                />
            );
        expect(molten(queueMarkup(false))).toBe(1);
        expect(molten(queueMarkup(true))).toBe(0);
        expect(text(queueMarkup(true))).toContain("Merge these 2 in this order…");
    });

    it("names no operating system, and uses no emoji", () => {
        for (const markup of [
            html(answer([])),
            html(answer([fix("working", { pr: 4110 })])),
            html(answer([fix("ready", { pr: 4110 })])),
        ]) {
            expect(markup).not.toMatch(/\b(Mac|macOS|Finder|Windows|Linux|Explorer)\b/);
            expect(markup).not.toMatch(/\p{Extended_Pictographic}/u);
        }
    });
});

describe("the security fix block, in French", () => {
    beforeAll(() => I18nModel.getInstance().setLanguageSetting("fr"));
    afterAll(() => I18nModel.getInstance().setLanguageSetting("en"));

    it("words the first-time ask as the mockup does", () => {
        const body = text(html(answer([])));
        expect(body).toContain("Une alerte de sécurité bloque 3 pull requests");
        expect(body).toContain(
            "L'analyse des dépendances (Dependency security / Scan dependencies) échoue sur develop et sur #4102, #4105, #4107."
        );
        expect(body).toContain("Lancer le correctif");
        expect(body).toContain("Le lancer seul à chaque fois");
        expect(body).toContain("Plus tard");
    });

    it("words the advisories by dependency as the mockup of #2748 does", () => {
        const tar = answer([], { securityblocks: [TarBlock] });
        const body = text(html(tar));
        expect(body).toContain("1 dépendance à mettre à jour · 17 avis");
        expect(body).toContain("17 avis");
        expect(body).toContain("Élevée");
        expect(body).toContain("App livrée");
        expect(body).toContain("tar 7.5.22 → 7.5.24");
        expect(body).not.toContain("Module");
        const groups = securityDependencyGroups(TarAdvisories);
        const open = renderToStaticMarkup(
            <DependencyList
                groups={groups}
                advisoryCount={17}
                mode="raised"
                open={new Set(groups.map((g) => g.key))}
                showAll={new Set()}
                onToggle={() => {}}
                onShowAll={() => {}}
            />
        );
        expect(text(open)).toContain("1 dépendance montée · 17 avis");
        expect(text(open)).toContain("Afficher les 11 autres");
        expect(open).toContain('data-tip="Ouvrir l&#x27;avis sur GitHub"');
        expect(text(open)).toContain(when("2026-11-24", "dayYear", { timeZone: "UTC", locale: "fr" }));
        expect(text(open)).toContain("24 nov. 2026");
        const ready = html(
            answer([fix("ready", { pr: 4110, resolution: "bump" })], {
                securityblocks: [TarBlock],
                ready: [...answer([]).ready, pr(4110)],
            })
        );
        expect(text(ready)).toContain("Monte 1 dépendance à sa version corrigée.");
    });

    it("words the fix at work, ready and merged", () => {
        const working = html(
            answer([fix("working", { pr: 4110, ticket: 4109, auto: true, agentname: "Lucie", resolution: "bump" })])
        );
        expect(text(working)).toContain("Correctif de sécurité en cours · ticket #4109");
        expect(text(working)).toContain("3 dépendances à mettre à jour sur develop bloquent #4102, #4105, #4107.");
        expect(text(working)).toContain("Lucie monte les dépendances aux versions corrigées, puis lance la CI locale.");
        expect(text(working)).toContain("Débloquera #4102 #4105 #4107");
        expect(text(working)).toContain("lancé tout seul");
        const ready = html(answer([fix("ready", { pr: 4110 })], { ready: [...answer([]).ready, pr(4110)] }));
        expect(text(ready)).toContain("Fusionner #4110 débloque #4102, #4105, #4107");
        expect(text(ready)).toContain("Fusionner #4110…");
        const merged = html(
            answer([fix("merged", { pr: 4110, mergedat: Now, unblocks: [4102, 4105, 4107] })], { securityblocks: [] })
        );
        expect(text(merged)).toContain("#4110 fusionnée · 3 pull requests débloquées");
    });

    it("words each outcome of the step after the merge, as the mockup's fourth step does", () => {
        const checks = (state: "success" | "pending") => ({
            state,
            success: state === "success" ? 4 : 3,
            failure: 0,
            pending: state === "pending" ? 1 : 0,
            checks: [],
        });
        const outcomes: SecurityUnblocked[] = [
            { pr: 4101, outcome: "updated" },
            { pr: 4102, outcome: "rerun" },
            { pr: 4103, outcome: "handed", agent: "Bastien" },
            { pr: 4104, outcome: "queued", agent: "Bastien" },
            { pr: 4105, outcome: "waits", agent: "Lucie" },
            { pr: 4106, outcome: "waits" },
            { pr: 4107, outcome: "conflicts" },
            { pr: 4108, outcome: "left" },
            { pr: 4109, outcome: "gone" },
            { pr: 4110, outcome: "failed", detail: "gh said no" },
            { pr: 4111, outcome: "handed" },
        ];
        const f = fix("merged", {
            pr: 4120,
            mergedat: Now - 60_000,
            unblocks: outcomes.map((item) => item.pr),
            unblockedat: Now - 30_000,
            unblocked: outcomes,
        });
        const list = [4101, 4102, 4103, 4104, 4105, 4106, 4107, 4108, 4110, 4111].map((n) =>
            pr(n, { ci: checks(n === 4101 ? "pending" : "success") })
        );
        const markup = html(answer([f], { securityblocks: [], ready: list }));
        const body = text(markup);
        expect(body).toContain("#4101 mise à jour sur develop · vérifications en cours");
        expect(body).toContain("#4102 contenait déjà le correctif : vérifications relancées · vérifications réussies");
        expect(body).toContain("#4103 Bastien y travaillait : rebase confié à Bastien");
        expect(body).toContain("#4104 Bastien y travaille : le rebase lui est confié à la fin de sa tâche");
        expect(body).toContain("#4105 Lucie y travaille : laissée telle quelle");
        expect(body).toContain("#4106 Quelqu'un y travaille : laissée telle quelle");
        expect(body).toContain("#4107 en conflit avec develop : demandez un rebase depuis sa carte");
        expect(body).toContain(
            "#4108 aucune de ses vérifications n'échoue : laissée telle quelle · vérifications réussies"
        );
        expect(body).toContain("#4109 n'est plus ouverte");
        expect(body).toContain("#4110 n'a pas pu être mise à jour sur le tronc corrigé : à vous de jouer · gh said no");
        expect(body).toContain("#4111 Un agent y travaillait : le rebase lui est confié");
        expect(body).toContain("MoltenTerm a remis à jour celles qu'il pouvait");
    });

    it("words a pull request that is a draft again, with the no-break space before the colon", () => {
        const draftAgain = html(
            answer(
                [
                    fix("needsyou", {
                        pr: 4110,
                        reason: "notready",
                        readiedat: Now - 5000,
                        readyconfirmed: true,
                        ticket: 4109,
                        blockid: "block-1",
                    }),
                ],
                { drafts: [pr(4110, { draft: true })] }
            )
        );
        expect(draftAgain).toContain("Sa pull request #4110 est de nouveau un brouillon :");
        expect(text(draftAgain)).toContain("Marquez-la comme prête vous-même");
        expect(text(draftAgain)).toContain("Aller à #4110");
    });
});
