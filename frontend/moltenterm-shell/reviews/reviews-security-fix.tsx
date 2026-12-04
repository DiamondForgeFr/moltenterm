// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The security fix block at the top of the Integration list (FR-REV-036 AC17, #2591; mockup of #2511): the failed dependency
// scan that is not any pull request's own, with its advisories, and where its fix stands. Four steps in the mockup (the
// first-time ask, the fix at work, ready to merge, after the merge) and the ones a fix has besides (waiting for a place,
// needing the developer, stopped, failed). What it draws is security-fix-panel-model.ts's; what its buttons do is
// security-fix-block-actions.ts's, through the calls wavesrv checks. The orange button is the panel's one filled action,
// and the block holds it only while it needs the developer (ask, ready, needs you, failed). Numbers are PR numbers, as
// GitHub and the Validate sheet name them, each a link to its card; a link to a card names it as the card does, its ticket
// first when it has one ("#2700 · PR #2706", #2712). The advisories are listed by dependency (#2748): one folded row for a
// package, whatever the number of advisories on it, which opens on them; security-advisory-groups.ts does the grouping.

import { cn, fireAndForget } from "@/util/util";
import {
    ArrowRight,
    Bot,
    ChevronDown,
    ChevronRight,
    CircleStop,
    ExternalLink,
    Hourglass,
    LockOpen,
    ShieldAlert,
    ShieldCheck,
    X,
    type LucideIcon,
} from "lucide-react";
import { useId, useMemo, useState } from "react";
import { codingAgentName } from "../coding-agent/coding-agent";
import { t as translate, useLocale, useT, useTCount, type TFunction } from "../i18n/i18n";
import { useWordPhrase, type Phrase } from "../i18n/phrase";
import { openWebLink } from "../open-web-link";
import { showPanel } from "../review/review-panels";
import { StateMark, type StateMarkKind } from "../state-mark";
import { MoltenButton } from "../suite/button";
import { Tag, type TagTone } from "../suite/labels";
import { DominoLoader } from "../suite/suite";
import { duration, when } from "../time-format";
import { isLocalCheck, type ReviewPr, type ReviewsAnswer } from "./reviews-model";
import type { SecurityAdvisory, SecuritySurface } from "./reviews-security-model";
import {
    advisoryLink,
    securityDependencyGroups,
    severityOf,
    toggledKey,
    UnnamedKey,
    type SecurityDependencyGroup,
    type SecuritySeverity,
} from "./security-advisory-groups";
import { launchSecurityFix, stopSecurityFixOf } from "./security-fix-block-actions";
import { isSecurityFixStalled, isSecurityFixStoppable, type SecurityFix } from "./security-fix-model";
import {
    securityPrTicket,
    securityUnblockMark,
    securityUnblockRows,
    securityUnblockSummary,
    type SecurityBlockStep,
    type SecurityFixBlockView,
    type SecurityUnblockRow,
    type SecurityUnblockSummary,
} from "./security-fix-panel-model";

// A small control keeps its drawn size and gets a hit area of at least 24 px around it.
const HitArea = "relative before:absolute before:-inset-x-1 before:-inset-y-1 before:content-['']";

// The block's edge by step, as a card's rail says it by heat: blocked ember, at work glowing at 60 %, waiting for the
// developer violet, ready patina, the rest a line.
const StepLines: Record<SecurityBlockStep, string> = {
    ask: "shadow-[inset_3px_0_0_var(--mt-state-blocked)]",
    failed: "shadow-[inset_3px_0_0_var(--mt-state-blocked)]",
    waiting: "shadow-[inset_3px_0_0_var(--mt-line-2)]",
    working: "shadow-[inset_3px_0_0_color-mix(in_srgb,var(--mt-state-running)_60%,transparent)]",
    needsyou: "shadow-[inset_3px_0_0_var(--mt-state-waiting)]",
    ready: "shadow-[inset_3px_0_0_var(--mt-state-ready)]",
    merged: "shadow-[inset_3px_0_0_var(--mt-line-2)]",
    stopped: "shadow-[inset_3px_0_0_var(--mt-line-2)]",
};

// The tile's Lucide glyph and its colour, by step.
const StepTiles: Record<Exclude<SecurityBlockStep, "working">, { Glyph: LucideIcon; tone: string }> = {
    ask: { Glyph: ShieldAlert, tone: "text-[var(--mt-state-blocked)]" },
    failed: { Glyph: ShieldAlert, tone: "text-[var(--mt-state-blocked)]" },
    waiting: { Glyph: Hourglass, tone: "text-secondary" },
    needsyou: { Glyph: Bot, tone: "text-[var(--mt-state-waiting)]" },
    ready: { Glyph: ShieldCheck, tone: "text-[var(--mt-state-ready)]" },
    merged: { Glyph: LockOpen, tone: "text-secondary" },
    stopped: { Glyph: CircleStop, tone: "text-muted" },
};

function prList(numbers: readonly number[]): string {
    return numbers.map((n) => `#${n}`).join(", ");
}

function Tile({ step }: { step: SecurityBlockStep }) {
    const running = step === "working";
    const entry = running ? null : StepTiles[step];
    const Glyph = entry?.Glyph;
    return (
        <div
            className={cn(
                "grid h-[28px] w-[28px] shrink-0 place-items-center rounded-4 border border-[var(--mt-line-2)] bg-[var(--mt-surface-3)]",
                running ? "text-[var(--mt-state-running)]" : entry.tone
            )}
            data-testid="reviews-security-fix-tile"
        >
            {running ? (
                <span className="inline-flex scale-75" aria-hidden>
                    <DominoLoader />
                </span>
            ) : (
                <Glyph size={16} strokeWidth={2} aria-hidden />
            )}
        </div>
    );
}

// How many advisories a dependency shows before "Show the N others".
const FirstShown = 6;

// The heat scale alone says how severe: critical and high take the ember, moderate the straw, the rest stay neutral. The
// word always says it (a tone is never the only mark).
const SeverityTones: Record<SecuritySeverity, TagTone> = {
    critical: "danger",
    high: "danger",
    moderate: "warning",
    low: "neutral",
    info: "neutral",
    unknown: "neutral",
};

const ReachWords: Record<SecuritySurface, string> = {
    "shipped-runtime": "shipped",
    "developer-build-install": "build",
    "docs-only": "docs",
    "needs-review": "review",
};

function SeverityTag({ severity }: { severity: SecuritySeverity }) {
    const t = useT();
    return (
        <Tag tone={SeverityTones[severity]} pattern={severity === "unknown" ? "dashed" : "solid"}>
            {t(`reviews.securityFix.severity.${severity}`)}
        </Tag>
    );
}

// How far the dependency reaches: the docs sit in the sink, an unclassified one is dashed, the others are plain.
function ReachTag({ surface }: { surface: SecuritySurface | "" }) {
    const t = useT();
    if (surface === "") {
        return null;
    }
    return (
        <Tag
            tone={surface === "docs-only" ? "sunk" : "neutral"}
            pattern={surface === "needs-review" ? "dashed" : "solid"}
        >
            {t(`reviews.securityFix.reach.${ReachWords[surface]}`)}
        </Tag>
    );
}

// An advisory's page opens where the app opens every address it read (openWebLink), and the click stops there: the card
// around it does not also run.
export function openAdvisory(url: string, e: React.SyntheticEvent) {
    e.stopPropagation();
    fireAndForget(() => openWebLink(url));
}

// One advisory of an open dependency: its id as a link to its page (built from the id alone), its severity, the day it came
// out when that is known, and its one-line summary, whole in the tip.
function AdvisoryItem({ advisory }: { advisory: SecurityAdvisory }) {
    const t = useT();
    const link = advisoryLink(advisory.id);
    const published = advisory.published ?? "";
    const day = published ? when(published, "dayYear", { timeZone: "UTC" }) : "";
    const linkTip = link ? t(`reviews.securityFix.advisory.link.${link.kind}`) : "";
    return (
        <div
            className="border-b border-[var(--mt-line-1)] py-[5px] last:border-b-0"
            data-testid="reviews-security-fix-advisory"
            data-id={advisory.id}
        >
            <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                {link ? (
                    <button
                        type="button"
                        onClick={(e) => openAdvisory(link.url, e)}
                        data-tip={linkTip}
                        aria-label={`${advisory.id}: ${linkTip}`}
                        className="inline-flex cursor-pointer items-center gap-[3px] font-mono text-11 text-primary underline decoration-[color-mix(in_srgb,var(--mt-text-1)_35%,transparent)] underline-offset-2 hover:decoration-current"
                        data-url={link.url}
                        data-testid="reviews-security-fix-advisory-link"
                    >
                        {advisory.id}
                        <ExternalLink size={10} strokeWidth={2} aria-hidden className="text-muted" />
                    </button>
                ) : (
                    <span className="font-mono text-11 text-primary">{advisory.id}</span>
                )}
                <SeverityTag severity={severityOf(advisory.severity)} />
                {day ? (
                    <time
                        dateTime={published}
                        data-tip={t("reviews.securityFix.advisory.published", { date: day })}
                        className="ml-auto text-11 whitespace-nowrap text-muted"
                    >
                        {day}
                    </time>
                ) : null}
            </div>
            {advisory.summary ? (
                <div className="mt-0.5 truncate text-12 leading-4 text-secondary" data-tip={advisory.summary}>
                    {advisory.summary}
                </div>
            ) : null}
        </div>
    );
}

// What a dependency row says of its versions: from the installed one to the fixed one, what it does not know, or that a
// review records why the advisories do not apply.
function versionsText(t: TFunction, group: SecurityDependencyGroup, review: boolean): string {
    if (group.name === "") {
        return "";
    }
    if (review) {
        return t("reviews.securityFix.table.notApplicable");
    }
    if (group.fixedKnown && group.fixed !== "") {
        return group.installed ? `${group.installed} → ${group.fixed}` : group.fixed;
    }
    const unknown = t("reviews.securityFix.deps.unknownFixed");
    return group.installed ? `${group.installed} · ${unknown}` : unknown;
}

// The row of one dependency, folded by default: its name, what is installed and what it goes to, its highest severity, how far
// it reaches and how many advisories hold it. The row is the button that opens its advisories.
function DependencyRow({
    group,
    mixed,
    review,
    open,
    showAll,
    onToggle,
    onShowAll,
}: {
    group: SecurityDependencyGroup;
    // the set holds several ecosystems: a name that is not a Go module's path says which one it is of
    mixed: boolean;
    review: boolean;
    open: boolean;
    showAll: boolean;
    onToggle: () => void;
    onShowAll: () => void;
}) {
    const t = useT();
    const tc = useTCount();
    const panelId = useId();
    const unnamed = group.name === "";
    const ecosystem = group.ecosystem.toLowerCase();
    const name = unnamed
        ? t("reviews.securityFix.deps.unnamed")
        : mixed && ecosystem !== "" && ecosystem !== "go"
          ? `${group.ecosystem} · ${group.name}`
          : group.name;
    const versions = versionsText(t, group, review);
    const shown = showAll ? group.advisories : group.advisories.slice(0, FirstShown);
    const rest = group.advisories.length - shown.length;
    const Chevron = open ? ChevronDown : ChevronRight;
    return (
        <div
            role="listitem"
            className="border-b border-[var(--mt-line-1)] last:border-b-0"
            data-testid="reviews-security-fix-dep"
            data-package={group.name}
        >
            <button
                type="button"
                onClick={onToggle}
                aria-expanded={open}
                aria-controls={open ? panelId : undefined}
                className="flex min-h-7 w-full cursor-pointer flex-wrap items-center gap-x-2 gap-y-1 rounded-4 py-1 pr-1 text-left hover:bg-veil/5"
            >
                <span className="inline-flex min-w-0 flex-1 items-center gap-1.5">
                    <Chevron size={12} strokeWidth={2} aria-hidden className="shrink-0 text-muted" />
                    <span className="min-w-0 truncate text-12 font-medium text-primary" data-tip={name}>
                        {name}
                    </span>
                    {versions ? (
                        <span className="shrink-0 font-mono text-11 whitespace-nowrap text-secondary">{versions}</span>
                    ) : null}
                </span>
                <span className="inline-flex w-full flex-none items-center gap-1.5 pl-[18px] @[24rem]/deps:ml-auto @[24rem]/deps:w-auto @[24rem]/deps:pl-0">
                    <SeverityTag severity={group.severity} />
                    <ReachTag surface={group.surface} />
                    <span className="text-11 whitespace-nowrap text-muted tabular-nums">
                        {tc("reviews.securityFix.deps.count", group.advisories.length, {
                            count: group.advisories.length,
                        })}
                    </span>
                </span>
            </button>
            {open ? (
                <div
                    id={panelId}
                    className="mb-1.5 ml-[18px] rounded-4 bg-[color-mix(in_srgb,var(--mt-sink)_18%,transparent)] px-2 py-0.5"
                >
                    {shown.map((advisory) => (
                        <AdvisoryItem key={advisory.id} advisory={advisory} />
                    ))}
                    {rest > 0 ? (
                        <div className="pt-1 pb-0.5">
                            <MoltenButton
                                variant="ghost"
                                size="sm"
                                type="button"
                                onClick={onShowAll}
                                data-testid="reviews-security-fix-advisories-more"
                            >
                                {tc("reviews.securityFix.deps.more", rest, { count: rest })}
                            </MoltenButton>
                        </div>
                    ) : null}
                </div>
            ) : null}
        </div>
    );
}

// What the head line of the list calls its rows: still to update, raised by the pull request, or to review (the fix records
// why the advisories do not apply instead of raising versions).
export type DependencyListMode = "update" | "raised" | "review";

const HeadKeys: Record<DependencyListMode, string> = {
    update: "reviews.securityFix.deps.head",
    raised: "reviews.securityFix.deps.headRaised",
    review: "reviews.securityFix.deps.headReview",
};

// The dependencies to update, one row each (#2748): a head line that counts them and their advisories, then the rows, folded
// until the developer opens one. What is open is the block's state, given here as props.
export function DependencyList({
    groups,
    advisoryCount,
    mode,
    open,
    showAll,
    onToggle,
    onShowAll,
}: {
    groups: readonly SecurityDependencyGroup[];
    advisoryCount: number;
    mode: DependencyListMode;
    open: ReadonlySet<string>;
    showAll: ReadonlySet<string>;
    onToggle: (key: string) => void;
    onShowAll: (key: string) => void;
}) {
    const t = useT();
    const tc = useTCount();
    const ecosystems = new Set(groups.map((g) => g.ecosystem.toLowerCase()).filter(Boolean));
    const head = tc(HeadKeys[mode], groups.length, { count: groups.length });
    const advisories = tc("reviews.securityFix.deps.count", advisoryCount, { count: advisoryCount });
    return (
        <div className="@container/deps flex min-w-0 flex-col" data-testid="reviews-security-fix-deps">
            <div className="border-b border-[var(--mt-line-1)] pb-[3px] text-11 font-medium text-muted">
                {`${head} · ${advisories}`}
            </div>
            <div
                role="list"
                aria-label={
                    mode === "raised" ? t("reviews.securityFix.table.ariaRaised") : t("reviews.securityFix.table.aria")
                }
                className="flex flex-col"
            >
                {groups.map((group) => (
                    <DependencyRow
                        key={group.key}
                        group={group}
                        mixed={ecosystems.size > 1}
                        review={mode === "review"}
                        open={open.has(group.key)}
                        showAll={showAll.has(group.key)}
                        onToggle={() => onToggle(group.key)}
                        onShowAll={() => onShowAll(group.key)}
                    />
                ))}
            </div>
        </div>
    );
}

// A pull request as its card names it (#2712): "#2700 · PR #2706" beside a ticket, else "#2706".
function prRefText(t: TFunction, answer: ReviewsAnswer, number: number): string {
    const ticket = securityPrTicket(answer, number);
    return ticket > 0 ? t("reviews.securityFix.prRef", { ticket, pr: number }) : `#${number}`;
}

// The pull requests the block holds or its fix's merge unblocks, each a link to its card.
function PrLinks({
    numbers,
    answer,
    onGo,
}: {
    numbers: readonly number[];
    answer: ReviewsAnswer;
    onGo: (number: number) => void;
}) {
    const t = useT();
    return (
        <>
            {numbers.map((number) => (
                <button
                    key={number}
                    type="button"
                    onClick={() => onGo(number)}
                    data-tip={t("reviews.securityFix.goToCard", { number })}
                    className={cn(
                        "inline-flex cursor-pointer items-center rounded-4 border border-[var(--mt-line-2)] px-[5px] text-11 leading-4 text-primary hover:bg-hover",
                        HitArea
                    )}
                    data-testid="reviews-security-fix-pr"
                >
                    {prRefText(t, answer, number)}
                </button>
            ))}
        </>
    );
}

function agentNameOf(fix: SecurityFix): string {
    return fix?.agentname || translate("reviews.securityFix.anAgent");
}

// The sentence under the title of an ask or a fix at work: how many dependencies are to update and what they block, then what
// the agent does. The count is the list's rows (#2748): 17 advisories on one package are one dependency to update.
function blocksSentence(
    tc: (key: string, count: number, vars?: Record<string, string | number>) => string,
    view: SecurityFixBlockView,
    count: number,
    trunk: string
): string {
    if (view.prs.length === 0) {
        return tc("reviews.securityFix.blocksTrunk", count, { count, trunk });
    }
    return tc("reviews.securityFix.blocks", count, { count, trunk, prs: prList(view.prs) });
}

function workingSentence(fix: SecurityFix): string {
    const name = agentNameOf(fix);
    if (fix.external) {
        return translate("reviews.securityFix.working.external");
    }
    if (fix.resolution === "bump") {
        return translate("reviews.securityFix.working.bump", { name });
    }
    if (fix.resolution === "notapplicable") {
        return translate("reviews.securityFix.working.review", { name });
    }
    return translate("reviews.securityFix.working.preparing", { name });
}

// Why a fix waits for a place, or needs the developer, in the interface language: MoltenTerm's own reason by its code, else
// the agent's own line.
function reasonText(t: TFunction, fix: SecurityFix): string {
    const detail = fix.outcome ?? "";
    if (fix.state === "waiting") {
        if (fix.reason === "machinebusy") {
            return t("reviews.securityFix.waiting.machineBusy");
        }
        if (fix.reason === "agentlimit") {
            return t("reviews.securityFix.waiting.agentLimit");
        }
        return t("reviews.securityFix.waiting.retry", { detail });
    }
    return t(`server.notif.secfix.why.${fix.reason || "outcome"}`, { detail, reason: detail });
}

// The sentence under the title of a merged fix: what the step after the merge did with the pull requests the advisories blocked.
function mergedSub(t: TFunction, summary: SecurityUnblockSummary, trunk: string): string {
    switch (summary) {
        case "running":
            return t("reviews.securityFix.merged.subRunning", { trunk });
        case "all":
            return t("reviews.securityFix.merged.subAll", { trunk });
        case "some":
            return t("reviews.securityFix.merged.subSome", { trunk });
        case "none":
            return t("reviews.securityFix.merged.subNone", { trunk });
    }
    return t("reviews.securityFix.merged.sub", { trunk });
}

// What a pull request that was blocked is doing now, one row of the fourth step.
function unblockText(t: TFunction, row: SecurityUnblockRow, trunk: string): string {
    const progress = t(`reviews.securityFix.after.progress.${row.progress}`, { trunk });
    const outcome = row.outcome;
    const agent = outcome?.agent ?? "";
    switch (outcome?.outcome) {
        case "updated":
            return `${t("reviews.securityFix.after.updated", { trunk })} · ${progress}`;
        case "rerun":
            return `${t("reviews.securityFix.after.rerun")} · ${progress}`;
        case "handed":
            return agent
                ? t("reviews.securityFix.after.handed", { agent })
                : t("reviews.securityFix.after.handedAnon", { agent: t("reviews.securityFix.anAgent") });
        case "queued":
            return t("reviews.securityFix.after.queued", { agent: agent || t("reviews.securityFix.anAgent") });
        case "waits":
            return t("reviews.securityFix.after.waits", { agent: agent || t("reviews.securityFix.after.someone") });
        case "conflicts":
            return t("reviews.securityFix.after.conflicts", { trunk });
        case "left":
            return row.progress === "waiting" || row.progress === "gone"
                ? t("reviews.securityFix.after.left")
                : `${t("reviews.securityFix.after.left")} · ${progress}`;
        case "gone":
            return t("reviews.securityFix.after.progress.gone");
        case "failed": {
            const failed = t("reviews.securityFix.after.failed", { trunk });
            return outcome.detail ? `${failed} · ${outcome.detail}` : failed;
        }
    }
    return row.pending ? t("reviews.securityFix.after.pending", { trunk }) : progress;
}

function UnblockRow({
    row,
    trunk,
    answer,
    onGo,
}: {
    row: SecurityUnblockRow;
    trunk: string;
    answer: ReviewsAnswer;
    onGo: (number: number) => void;
}) {
    const t = useT();
    const text = unblockText(t, row, trunk);
    const mark: StateMarkKind = securityUnblockMark(row);
    return (
        <div className="flex items-center gap-2 text-12" data-testid="reviews-security-fix-after-row" data-pr={row.pr}>
            {row.pending ? (
                <span className="inline-flex w-3 shrink-0 scale-75 justify-center" aria-hidden>
                    <DominoLoader />
                </span>
            ) : (
                <StateMark kind={mark} label={t(`reviews.securityFix.after.mark.${mark}`)} />
            )}
            <button
                type="button"
                onClick={() => onGo(row.pr)}
                data-tip={t("reviews.securityFix.goToCard", { number: row.pr })}
                className={cn("min-w-[44px] cursor-pointer text-left text-primary hover:underline", HitArea)}
            >
                {prRefText(t, answer, row.pr)}
            </button>
            <span className="min-w-0 text-secondary">{text}</span>
        </div>
    );
}

// The agent's own line, docked at the bottom edge of the block as the one under a card: who works, with which tool and on
// which branch, what it does and for how long, and the way to its terminal and to Stop.
function AgentBar({
    fix,
    pr,
    now,
    stoppable,
    stopping,
    onStop,
    onGo,
}: {
    fix: SecurityFix;
    pr: ReviewPr;
    now: number;
    stoppable: boolean;
    stopping: boolean;
    onStop: () => void;
    onGo: () => void;
}) {
    const t = useT();
    const pending = pr?.ci?.pending ?? 0;
    const total = pr?.ci?.checks?.length ?? 0;
    const status =
        fix.state === "needsyou"
            ? t("reviews.securityFix.bar.waits")
            : pending > 0 && total > 0
              ? t("reviews.securityFix.bar.ci", { done: Math.max(0, total - pending), total })
              : t("reviews.securityFix.bar.working");
    const tool = codingAgentName(fix.agent ?? "");
    return (
        <div
            className="-mx-3 -mb-2.5 flex min-w-0 flex-wrap items-center gap-x-1.5 border-t border-[color-mix(in_srgb,var(--mt-line-2)_50%,transparent)] bg-sink/20 py-1 pr-2 pl-3.5 text-11 leading-5 text-muted"
            data-testid="reviews-security-fix-agent"
        >
            <Bot size={12} strokeWidth={2} aria-hidden className="shrink-0" />
            <span className="font-medium text-primary">{agentNameOf(fix)}</span>
            {tool || fix.branch ? (
                <span className="min-w-0 truncate">
                    {tool}
                    {tool && fix.branch ? " · " : ""}
                    {fix.branch ? <span className="font-mono">{fix.branch}</span> : null}
                </span>
            ) : null}
            <span className="inline-flex items-center gap-1 text-[var(--mt-state-running)]">
                {fix.state === "working" ? (
                    <span className="-mx-1 inline-flex scale-75" aria-hidden>
                        <DominoLoader />
                    </span>
                ) : null}
                {status}
            </span>
            {fix.startedat > 0 ? <span>· {duration(now - fix.startedat, "coarse")}</span> : null}
            <span className="ml-auto flex items-center gap-1">
                {fix.blockid && fix.state === "working" ? (
                    <MoltenButton
                        variant="ghost"
                        size="sm"
                        type="button"
                        onClick={onGo}
                        className={cn("inline-flex h-5 items-center gap-1 px-1.5 py-0", HitArea)}
                        data-testid="reviews-security-fix-go"
                    >
                        {t("reviews.securityFix.go")}
                        <ArrowRight size={12} strokeWidth={2} aria-hidden />
                    </MoltenButton>
                ) : null}
                {stoppable && fix.state === "working" ? (
                    <MoltenButton
                        variant="ghost"
                        size="sm"
                        type="button"
                        onClick={onStop}
                        aria-busy={stopping || undefined}
                        data-tip={t("reviews.securityFix.stopTitle")}
                        className={cn("inline-flex h-5 items-center gap-1 px-1.5 py-0", HitArea)}
                        data-testid="reviews-security-fix-stop"
                    >
                        <CircleStop size={12} strokeWidth={2} aria-hidden />
                        {t("reviews.securityFix.stop")}
                    </MoltenButton>
                ) : null}
            </span>
        </div>
    );
}

export function SecurityFixBlock({
    view,
    answer,
    dir,
    repo,
    trunk,
    now,
    onGoToCard,
    onValidate,
    onAssistedReview,
    onLater,
    onDismiss,
}: {
    view: SecurityFixBlockView;
    answer: ReviewsAnswer;
    dir: string;
    repo: string;
    trunk: string;
    // The minute clock, for how long the agent has worked.
    now: number;
    onGoToCard: (number: number) => void;
    // The merge goes through the Validate sheet every pull request has: nothing merges before the developer confirms there.
    onValidate: (pr: ReviewPr) => void;
    onAssistedReview: (pr: ReviewPr) => void;
    // Put the ask off, hide what a merge unblocked.
    onLater: () => void;
    onDismiss: () => void;
}) {
    const t = useT();
    const tc = useTCount();
    const word = useWordPhrase();
    useLocale();
    const [busy, setBusy] = useState<string>(null);
    const [problem, setProblem] = useState<Phrase>(null);
    // The rows the developer opened, and the ones whose six advisories he widened to all: the block's own state, kept while
    // the answer refreshes, since a dependency keeps its key.
    const [open, setOpen] = useState<ReadonlySet<string>>(() => new Set([UnnamedKey]));
    const [showAll, setShowAll] = useState<ReadonlySet<string>>(() => new Set());
    const groups = useMemo(() => securityDependencyGroups(view.advisories), [view.advisories]);
    const { step, fix, pr, block } = view;
    const filled = view.needsYou;
    // The first time, the ask is three buttons; once he answered it, MoltenTerm only offers the fix (FR-REV-036 AC10).
    const firstAsk = view.consent === "unasked";
    const stoppable = fix != null && isSecurityFixStoppable(fix);
    const run = (id: string, fn: () => Promise<Phrase>) => {
        if (busy != null) {
            return;
        }
        setBusy(id);
        setProblem(null);
        fireAndForget(async () => {
            try {
                setProblem(await fn());
            } finally {
                setBusy(null);
            }
        });
    };
    const launch = (id: string, answerKind?: "ask" | "always") =>
        run(id, () => launchSecurityFix({ dir, repo, trunk, fingerprint: view.key, answer: answerKind }));
    const stop = () => run("stop", () => stopSecurityFixOf(dir, fix.fingerprint));
    const goToTerminal = () => fireAndForget(() => showPanel(fix.blockid));
    const primary = (id: string, label: string, title: string | undefined, onClick: () => void) => (
        <MoltenButton
            variant={filled ? "primary" : "secondary"}
            type="button"
            onClick={onClick}
            aria-busy={busy === id || undefined}
            data-tip={title}
            className={cn("flex h-[26px] shrink-0 items-center gap-1.5 px-2.5 py-0", !filled && "whitespace-nowrap")}
            data-testid={`reviews-security-fix-${id}`}
            data-molten={filled || undefined}
        >
            {busy === id ? <DominoLoader /> : null}
            {label}
        </MoltenButton>
    );
    const ticket =
        fix?.ticket != null && fix.ticket > 0 ? (
            <span className="font-normal text-muted"> · {t("reviews.securityFix.ticket", { ticket: fix.ticket })}</span>
        ) : null;
    const name = agentNameOf(fix);
    const count = groups.length;
    const prCount = view.prs.length;
    let title: string;
    let sub: string;
    switch (step) {
        case "ask": {
            title =
                prCount > 0
                    ? tc("reviews.securityFix.ask.title", prCount, { count: prCount })
                    : t("reviews.securityFix.ask.titleTrunk", { trunk });
            const check = block?.check ?? "";
            sub =
                block?.trunkfailing && prCount > 0
                    ? t("reviews.securityFix.ask.subTrunkPrs", { check, trunk, prs: prList(view.prs) })
                    : prCount > 0
                      ? t("reviews.securityFix.ask.subPrs", { check, prs: prList(view.prs) })
                      : t("reviews.securityFix.ask.subTrunk", { check, trunk });
            break;
        }
        case "working":
            title = t("reviews.securityFix.working.title");
            sub = `${blocksSentence(tc, view, count, trunk)} ${workingSentence(fix)}`;
            break;
        case "waiting":
            title = t("reviews.securityFix.waiting.title");
            sub = reasonText(t, fix);
            break;
        case "needsyou":
            title = fix.ticket
                ? t("reviews.securityFix.needsYou.title", { name, ticket: fix.ticket })
                : t("reviews.securityFix.needsYou.titleNoTicket");
            sub = view.draftAgain ? t("reviews.securityFix.needsYou.draftAgain", { pr: fix.pr }) : reasonText(t, fix);
            break;
        case "ready":
            title =
                prCount > 0
                    ? t("reviews.securityFix.ready.title", { pr: fix.pr, prs: prList(view.prs) })
                    : t("reviews.securityFix.ready.titleAlone", { pr: fix.pr });
            sub = readySentence(t, tc, fix, pr, count);
            break;
        case "merged":
            title = fix.pr
                ? tc("reviews.securityFix.merged.title", prCount, { pr: fix.pr, count: prCount })
                : t("reviews.securityFix.merged.titleNoPr");
            sub = mergedSub(t, securityUnblockSummary(fix), fix.trunk || trunk);
            break;
        case "stopped":
            title = t("reviews.securityFix.stopped.title");
            sub =
                prCount > 0
                    ? tc("reviews.securityFix.stopped.sub", count, { count, prs: prList(view.prs) })
                    : t("reviews.securityFix.stopped.subTrunk");
            break;
        case "failed":
            title = t("reviews.securityFix.failed.title");
            sub = fix.reason ? reasonText(t, fix) : (fix.outcome ?? "");
            break;
    }
    // #2819: another pull request fixes these advisories already; the block says so, and its Stop follows that one.
    const fixedBy = stoppable && (fix.fixedby ?? 0) > 0 && !((fix.pr ?? 0) > 0) ? fix.fixedby : 0;
    if (fixedBy > 0 && (step === "working" || step === "needsyou")) {
        sub = `${sub} ${t("reviews.securityFix.fixedBy", { pr: fixedBy })}`;
    }
    // A run that stalled is relaunched or stopped, never left "at work".
    const stalled = isSecurityFixStalled(fix);
    const showList = step !== "merged" && groups.length > 0;
    const review = fix?.resolution === "notapplicable" && (step === "ready" || step === "working");
    const unblockLine = (step === "working" || step === "waiting" || step === "needsyou") && prCount > 0;
    const agentBar = (step === "working" || step === "needsyou") && fix != null && (fix.agentname || fix.branch);
    return (
        <section
            role="group"
            aria-label={t("reviews.securityFix.aria")}
            tabIndex={-1}
            className={cn(
                "@container/sfb relative flex shrink-0 flex-col gap-2 overflow-hidden rounded-4 border border-[var(--mt-line-2)] bg-[var(--mt-surface-2)] px-3 py-2.5 outline-none",
                StepLines[step]
            )}
            data-testid="reviews-security-fix"
            data-step={step}
            data-security-fix={view.key}
            data-filled={filled || undefined}
        >
            <div className="flex flex-wrap items-start gap-x-2.5 gap-y-1">
                <Tile step={step} />
                <div className="min-w-0 flex-1">
                    <div className="text-13 leading-5 font-semibold" data-testid="reviews-security-fix-title">
                        {title}
                        {step === "working" || step === "needsyou" || step === "waiting" ? ticket : null}
                    </div>
                    <div className="text-12 leading-[17px] text-secondary" data-testid="reviews-security-fix-sub">
                        {sub}
                    </div>
                </div>
                {fix?.auto && (step === "working" || step === "needsyou" || step === "waiting") ? (
                    // In a narrow block the tag goes under the title, in line with it, instead of squeezing the title
                    // into a few words a line.
                    <span
                        className="order-last w-full pl-[38px] @[26rem]/sfb:order-none @[26rem]/sfb:w-auto @[26rem]/sfb:pl-0"
                        data-testid="reviews-security-fix-auto-slot"
                    >
                        <Tag data-tip={t("reviews.securityFix.autoTitle")} data-testid="reviews-security-fix-auto">
                            {t("reviews.securityFix.auto", { time: when(fix.startedat, "clock") })}
                        </Tag>
                    </span>
                ) : null}
                {step === "merged" ? (
                    <MoltenButton
                        variant="icon"
                        type="button"
                        onClick={onDismiss}
                        aria-label={t("reviews.securityFix.merged.hide")}
                        data-tip={t("reviews.securityFix.merged.hide")}
                        data-testid="reviews-security-fix-hide"
                    >
                        <X size={12} strokeWidth={2} aria-hidden />
                    </MoltenButton>
                ) : null}
            </div>
            {showList ? (
                <DependencyList
                    groups={groups}
                    advisoryCount={view.advisories.length}
                    mode={review ? "review" : step === "ready" ? "raised" : "update"}
                    open={open}
                    showAll={showAll}
                    onToggle={(key) => setOpen((now) => toggledKey(now, key))}
                    onShowAll={(key) => setShowAll((now) => new Set(now).add(key))}
                />
            ) : null}
            {unblockLine ? (
                <div
                    className="flex flex-wrap items-center gap-1.5 text-12"
                    data-testid="reviews-security-fix-unblocks"
                >
                    <span className="text-muted">{t("reviews.securityFix.unblocks")}</span>
                    <PrLinks numbers={view.prs} answer={answer} onGo={onGoToCard} />
                </div>
            ) : null}
            {step === "merged" ? (
                <div className="flex flex-col gap-1" data-testid="reviews-security-fix-after">
                    {securityUnblockRows(answer, fix).map((row) => (
                        <UnblockRow
                            key={row.pr}
                            row={row}
                            trunk={fix.trunk || trunk}
                            answer={answer}
                            onGo={onGoToCard}
                        />
                    ))}
                </div>
            ) : null}
            {agentBar ? (
                <AgentBar
                    fix={fix}
                    pr={pr}
                    now={now}
                    stoppable={stoppable}
                    stopping={busy === "stop"}
                    onStop={stop}
                    onGo={goToTerminal}
                />
            ) : null}
            <div className="flex flex-wrap items-center gap-1.5" data-testid="reviews-security-fix-actions">
                {step === "ask" ? (
                    <>
                        {primary(
                            "launch",
                            t("reviews.securityFix.ask.launch"),
                            t("reviews.securityFix.ask.launchTitle"),
                            () => launch("launch", firstAsk ? "ask" : undefined)
                        )}
                        {firstAsk ? (
                            <MoltenButton
                                variant="secondary"
                                type="button"
                                onClick={() => launch("always", "always")}
                                aria-busy={busy === "always" || undefined}
                                data-tip={t("reviews.securityFix.ask.alwaysTitle")}
                                className="flex h-[26px] shrink-0 items-center gap-1.5 px-2.5 py-0 whitespace-nowrap"
                                data-testid="reviews-security-fix-always"
                            >
                                {busy === "always" ? <DominoLoader /> : null}
                                {t("reviews.securityFix.ask.always")}
                            </MoltenButton>
                        ) : null}
                        <MoltenButton
                            variant="ghost"
                            type="button"
                            onClick={onLater}
                            className="flex h-[26px] shrink-0 items-center gap-1.5 border border-transparent px-2.5 py-0 whitespace-nowrap"
                            data-testid="reviews-security-fix-later"
                        >
                            {t("reviews.securityFix.ask.later")}
                        </MoltenButton>
                    </>
                ) : null}
                {step === "ready" && fix != null ? (
                    <>
                        {pr != null
                            ? primary(
                                  "merge",
                                  t("reviews.securityFix.ready.merge", { pr: fix.pr }),
                                  t("reviews.securityFix.ready.mergeTitle", { pr: fix.pr }),
                                  () => onValidate(pr)
                              )
                            : null}
                        {pr != null ? (
                            <MoltenButton
                                variant="secondary"
                                type="button"
                                onClick={() => onAssistedReview(pr)}
                                className="flex h-[26px] shrink-0 items-center gap-1.5 px-2.5 py-0 whitespace-nowrap"
                                data-testid="reviews-security-fix-review"
                            >
                                {t("reviews.securityFix.ready.assistedReview")}
                            </MoltenButton>
                        ) : null}
                        {fix.prurl ? (
                            <MoltenButton
                                variant="ghost"
                                type="button"
                                onClick={() => fireAndForget(() => openWebLink(fix.prurl))}
                                className="flex h-[26px] shrink-0 items-center gap-1.5 border border-transparent px-2.5 py-0 whitespace-nowrap"
                                data-testid="reviews-security-fix-github"
                            >
                                <ExternalLink size={12} strokeWidth={2} aria-hidden />
                                {t("reviews.securityFix.ready.github")}
                            </MoltenButton>
                        ) : null}
                    </>
                ) : null}
                {step === "needsyou" && fix != null ? (
                    <>
                        {view.draftAgain && fix.pr > 0
                            ? primary(
                                  "draft",
                                  t("reviews.securityFix.needsYou.goToPr", { pr: fix.pr }),
                                  t("reviews.securityFix.needsYou.goToPrTitle"),
                                  () => onGoToCard(fix.pr)
                              )
                            : null}
                        {stalled && fixedBy === 0
                            ? primary(
                                  "relaunch",
                                  t("reviews.securityFix.relaunch"),
                                  t("reviews.securityFix.ask.launchTitle"),
                                  () => launch("relaunch")
                              )
                            : null}
                        {fix.blockid && ((view.draftAgain && fix.pr > 0) || (stalled && fixedBy === 0)) ? (
                            <MoltenButton
                                variant="secondary"
                                type="button"
                                onClick={goToTerminal}
                                className="flex h-[26px] shrink-0 items-center gap-1.5 px-2.5 py-0 whitespace-nowrap"
                                data-testid="reviews-security-fix-go"
                            >
                                {t("reviews.securityFix.needsYou.go")}
                            </MoltenButton>
                        ) : fix.blockid ? (
                            primary("go", t("reviews.securityFix.needsYou.go"), undefined, goToTerminal)
                        ) : null}
                        {stoppable ? (
                            <MoltenButton
                                variant="ghost"
                                type="button"
                                onClick={stop}
                                aria-busy={busy === "stop" || undefined}
                                data-tip={t("reviews.securityFix.stopTitle")}
                                className="flex h-[26px] shrink-0 items-center gap-1.5 border border-transparent px-2.5 py-0 whitespace-nowrap"
                                data-testid="reviews-security-fix-stop"
                            >
                                <CircleStop size={12} strokeWidth={2} aria-hidden />
                                {t("reviews.securityFix.stop")}
                            </MoltenButton>
                        ) : null}
                    </>
                ) : null}
                {step === "waiting" && stoppable ? (
                    <MoltenButton
                        variant="ghost"
                        type="button"
                        onClick={stop}
                        aria-busy={busy === "stop" || undefined}
                        data-tip={t("reviews.securityFix.stopTitle")}
                        className="flex h-[26px] shrink-0 items-center gap-1.5 border border-transparent px-2.5 py-0 whitespace-nowrap"
                        data-testid="reviews-security-fix-stop"
                    >
                        <CircleStop size={12} strokeWidth={2} aria-hidden />
                        {t("reviews.securityFix.stop")}
                    </MoltenButton>
                ) : null}
                {step === "stopped" || step === "failed"
                    ? primary(
                          "relaunch",
                          t("reviews.securityFix.relaunch"),
                          t("reviews.securityFix.ask.launchTitle"),
                          () => launch("relaunch")
                      )
                    : null}
            </div>
            {step === "ask" ? (
                <div className="text-11 leading-4 text-muted" data-testid="reviews-security-fix-note">
                    {firstAsk
                        ? t("reviews.securityFix.ask.note")
                        : view.consent === "on"
                          ? t("reviews.securityFix.ask.noteOn")
                          : t("reviews.securityFix.ask.noteOffer")}
                </div>
            ) : null}
            {step === "ready" && prCount > 0 ? (
                <div className="text-11 leading-4 text-muted" data-testid="reviews-security-fix-note">
                    {t("reviews.securityFix.ready.note", { prs: prList(view.prs), trunk })}
                </div>
            ) : null}
            {problem != null ? (
                <div className="text-12 leading-4 text-danger" role="status" data-testid="reviews-security-fix-problem">
                    {word(problem)}
                </div>
            ) : null}
        </section>
    );
}

// What the ready fix's pull request holds, in a sentence: what it does to the advisories, then what is green on it.
function readySentence(
    t: TFunction,
    tc: (key: string, count: number, vars?: Record<string, string | number>) => string,
    fix: SecurityFix,
    pr: ReviewPr,
    count: number
): string {
    const does =
        fix.resolution === "notapplicable"
            ? t("reviews.securityFix.ready.reviewDone")
            : tc("reviews.securityFix.ready.bump", count, { count });
    const checks = pr?.ci?.checks ?? [];
    const facts: string[] = [];
    if (checks.length > 0 && (pr.ci.success ?? 0) === checks.length) {
        facts.push(t("reviews.securityFix.ready.ci", { success: pr.ci.success, total: checks.length }));
    }
    if (checks.some((check) => isLocalCheck(check) && check.state === "success")) {
        facts.push(t("reviews.securityFix.ready.localCi"));
    }
    if (pr?.report?.state === "present") {
        facts.push(t("reviews.securityFix.ready.report"));
    }
    return facts.length === 0 ? does : `${does} ${facts.join(", ")}.`;
}
