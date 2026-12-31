// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The card's To handle tab (FR-BOSS-003, DS-BOSS-002): one row per thing the developer has to do, each with its own
// actions. The rows are read from the models that already hold each fact (the agent states, the notifications, the pull
// requests of the Integration panel), so nothing here is a second source of truth: a row leaves when the fact it shows
// is gone. A question answered by its notification's buttons is one row with its agent, not two. Pure, so the rules are
// tested without a window.

import {
    AgentHandoffDecision,
    AgentHandoffNotificationKeyPrefix,
    PendingHandoff,
    PendingHandoffBrief,
} from "../agent-handoff-types";
import { agentCallName, AgentStateInfo, agentStateLabel, AgentStatesData } from "../agent-state-model";
import { t, tCount } from "../i18n/i18n";
import { checkNeedsAnswer } from "../notification-attention";
import { badgeCount } from "../notification-rules";
import {
    ClickActionId,
    MoltentermNotification,
    NotificationAction,
    notificationMessage,
    notificationTitle,
    visibleActions,
} from "../notifications-model";
import {
    checkNames,
    checksOf,
    mergeableNow,
    needsRebase,
    ReadiedPrs,
    rebaseReason,
    ReviewPr,
    ReviewsAnswer,
    splitReviews,
} from "../reviews/reviews-model";
import { DurableSession } from "../sessions/sessions-model";
import { workspaceShownName } from "../workspace-default-name";
import { checkRowHandled, HandledRow, HandledRows } from "./boss-handled";
import type { Badge, PeekWaitingRow } from "./boss-overview";
import { attentionAgents } from "./boss-overview";
import {
    CardMarks,
    cardNews,
    PrFacts,
    PrGroup,
    prGroupsOf,
    siblingKeyOf,
    sortMembers,
    ToHandleCard,
} from "./boss-pr-cards";

export type ToHandleTone = "error" | "waiting" | "success";

// A line of text: a key with its variables (translated when shown), or text the source wrote itself.
export type TextRef = { key?: string; vars?: Record<string, string | number>; text?: string };

// What a button does: each reaches a door the app already has (the agent's pane, the Integration panel, the
// notification's own buttons, the PR page).
export type ToHandleRun =
    | { kind: "goto"; sessionId: string }
    | { kind: "integration"; dir: string; number: number }
    | { kind: "rerun"; dir: string; number: number }
    // Reruns the failing CI of several pull requests of a card at once (#2948).
    | { kind: "rerunall"; dir: string; numbers: number[] }
    | { kind: "external"; url: string }
    | { kind: "answer"; entry: MoltentermNotification; action: NotificationAction }
    // A hand-off request's answer: the route the request's notification answers through (FR-BOSS-005).
    | { kind: "handoff"; requestid: string; decision: AgentHandoffDecision }
    // Shows or hides the full brief in the row; nothing leaves the window.
    | { kind: "brief" }
    | { kind: "open"; entry: MoltentermNotification }
    // The developer did what a "go there and do it" notification asked: its situation closes (#1938).
    | { kind: "done"; entry: MoltentermNotification }
    // The developer handled it outside MoltenTerm: the row leaves for as long as the fact is the same (#2026).
    | { kind: "ignore" }
    | { kind: "later" };

export type ToHandleAction = {
    id: string;
    // The one primary action of the row, in the orange style.
    primary: boolean;
    // The label of every button but a notification's own, which carries its label.
    labelKey?: string;
    labelVars?: Record<string, string | number>;
    disabled: boolean;
    run: ToHandleRun;
};

// A file or a link the sender attached: what the row names and the brief lists.
export type HandoffAttachment = { name: string; detail: string };

// A request to hand work from one agent to another (FR-BOSS-005, #1891). Names and places are as wavesrv gave them,
// translated where they are shown: "" for a terminal that has no name, a workspace that has none.
export type HandoffRow = {
    requestid: string;
    from: string;
    to: string;
    fromPlace: string;
    toPlace: string;
    // One line of the goal.
    goal: string;
    files: HandoffAttachment[];
    links: HandoffAttachment[];
    // What the receiver would get, in full: "Read the brief".
    brief: PendingHandoffBrief;
};

export type ToHandleItem = {
    key: string;
    tone: ToHandleTone;
    // The notification the row is about: its title is the row's name when name is empty, and its message is the line
    // when lineFromNotice is set. Read when shown, so the language follows the app.
    notice: MoltentermNotification;
    lineFromNotice: boolean;
    name: string;
    line: TextRef;
    // The workspace of an agent, the project folder of a pull request, "" when none.
    place: string;
    // The workspace the row belongs to, when the source knows it ("" for a pull request, which names a project folder
    // instead: the group finds its workspace from dir).
    workspaceid?: string;
    // The project folder of a pull request's row.
    dir?: string;
    // When it started waiting (Unix ms), 0 when unknown: the oldest waits come first within a rank.
    since: number;
    rank: number;
    // A "go there and do it" notification the developer has read (went there, or saw it in its pane): still listed until
    // it resolves or is marked done, drawn as seen, and no longer counted by the badge (#1938).
    seen: boolean;
    actions: ToHandleAction[];
    // Set on the rows of the "Mise en relation" group: the card draws them apart, with what the receiver would see.
    handoff?: HandoffRow;
    // Set on the row of a pull request: what the card it joins reads of it (FR-BOSS-016).
    pr?: PrFacts;
    // Set on the row that stands for a card of pull requests: its members are the rows each one stands for on its own.
    // Its seen is the card's: nothing joined it since the developer saw it.
    card?: ToHandleCard;
};

// An agent that finished. blockid, tabid and sessionid are where its view and terminal are, for the card's Go to (#2195);
// since is when it finished (Unix ms, 0 when unknown), the episode an archived card holds for.
export type InfoItem = {
    key: string;
    name: string;
    place: string;
    workspaceid?: string;
    tabid?: string;
    blockid?: string;
    sessionid?: string;
    since?: number;
    line: TextRef;
};

// The mark of an agent that finished, once archived: the episode is the finish, so a new finish brings the card back.
export const InfoTone = "done";

export function infoHandledRow(info: Pick<InfoItem, "key" | "since">): HandledRow {
    return { key: info.key, since: info.since ?? 0, tone: InfoTone };
}

export type ToHandleList = {
    items: ToHandleItem[];
    info: InfoItem[];
    // Items set aside with Later, back at the next opening of the card.
    parked: number;
    // Their keys: a row that comes back from Later is not news.
    parkedKeys?: string[];
    // The pull requests that wait for the developer, by kind of wait and place, whether they show as a card or each on
    // its own (FR-BOSS-016): what the marks of the cards are reconciled with.
    groups?: PrGroup[];
    // The projects whose pull requests were read: a card of one of them that holds nothing is gone.
    loadedDirs?: string[];
};

export type ToHandleInput = {
    states: AgentStatesData;
    // The notifications the developer sees (not archived, not filtered out by the preferences).
    notifications: MoltentermNotification[];
    answers: Record<string, ReviewsAnswer>;
    readied: ReadiedPrs;
    sessions: DurableSession[];
    // The keys of the items set aside with Later.
    parked: Record<string, boolean>;
    // The rows the developer settled or ignored, for the episode they were in (#2026).
    handled?: HandledRows;
    // The hand-off requests wavesrv holds for the developer (#1926), none until a first reading is in.
    handoffs?: PendingHandoff[];
    // What the developer saw of the cards of pull requests, and which of them were grouped (FR-BOSS-016).
    cards?: CardMarks;
};

// The rank of a row: errors first (a stopped agent, a failing CI), then what waits for an answer, then what is ready.
const RankError = 0;
const RankWait = 1;
const RankReady = 2;

export function lastSegment(path: string): string {
    const parts = (path ?? "").split(/[/\\]+/).filter((p) => p !== "");
    return parts[parts.length - 1] ?? "";
}

// The buttons a notification offers, its own labels and order, without the click on the notification itself.
export function answerButtons(entry: MoltentermNotification): NotificationAction[] {
    return visibleActions(entry).filter((a) => a.id !== ClickActionId);
}

// The newest open notification that asks the agent's block something (a question, a permission, a prompt for Enter). A
// notification a row already stands for is not the agent's question: a hand-off request's is keyed to the block of the
// agent that asked.
function newestNoticeOf(
    notifications: MoltentermNotification[],
    blockid: string,
    consumed: Set<string>
): MoltentermNotification {
    let newest: MoltentermNotification = null;
    for (const entry of notifications) {
        if (entry.blockid !== blockid || consumed.has(entry.id) || !checkNeedsAnswer(entry)) {
            continue;
        }
        if (newest == null || (entry.updated ?? entry.time) > (newest.updated ?? newest.time)) {
            newest = entry;
        }
    }
    return newest;
}

function answerActions(entry: MoltentermNotification): ToHandleAction[] {
    return answerButtons(entry).map((action) => ({
        id: `answer:${action.id}`,
        primary: false,
        disabled: false,
        run: { kind: "answer", entry, action },
    }));
}

function laterAction(): ToHandleAction {
    return { id: "later", primary: false, labelKey: "boss.todo.later", disabled: false, run: { kind: "later" } };
}

function ignoreAction(): ToHandleAction {
    return { id: "ignore", primary: false, labelKey: "boss.todo.ignore", disabled: false, run: { kind: "ignore" } };
}

function doneAction(entry: MoltentermNotification): ToHandleAction {
    return { id: "done", primary: false, labelKey: "boss.todo.done", disabled: false, run: { kind: "done", entry } };
}

// A notification whose buttons only take the developer somewhere (a typed prompt waiting for Enter, #1938): nothing
// in it answers it, so the developer goes there, does it, and says so with Done. A question its buttons answer is not.
export function checkGoThere(entry: MoltentermNotification): boolean {
    return answerButtons(entry).every((action) => action.kind === "open");
}

// The first action of a row is its primary one: the answer a question offers first, else the way there.
function markPrimary(actions: ToHandleAction[]): ToHandleAction[] {
    return actions.map((action, i) => ({ ...action, primary: i === 0 }));
}

function sessionOf(sessions: DurableSession[], blockid: string): DurableSession {
    return (sessions ?? []).find((s) => s.blockid === blockid) ?? null;
}

function sinceOf(ms: number): number {
    return ms != null && Number.isFinite(ms) && ms > 0 ? ms : 0;
}

function prSince(pr: ReviewPr): number {
    const ms = Date.parse(pr.updatedat ?? "");
    return Number.isFinite(ms) && ms > 0 ? ms : 0;
}

// The row of an agent that waits or stopped on an error. A question its notification asks is answered in the row, by
// the same buttons, so the notification is consumed here and does not come again as a row of its own.
function agentItem(info: AgentStateInfo, input: ToHandleInput, consumed: Set<string>): ToHandleItem {
    const notice = newestNoticeOf(input.notifications, info.blockid, consumed);
    if (notice != null) {
        consumed.add(notice.id);
    }
    const session = sessionOf(input.sessions, info.blockid);
    const name = agentCallName(info);
    const failed = info.state === "error";
    const goTo: ToHandleAction = {
        id: "goto",
        primary: false,
        labelKey: "boss.todo.goTo",
        labelVars: { name },
        disabled: !session?.id,
        run: { kind: "goto", sessionId: session?.id ?? "" },
    };
    return {
        key: `agent:${info.blockid}`,
        tone: failed ? "error" : "waiting",
        notice,
        lineFromNotice: notice != null,
        name,
        line: failed
            ? { key: "boss.todo.agentError", vars: { name } }
            : { key: "boss.todo.agentWaiting", vars: { name } },
        place: workspaceShownName(session?.workspacename ?? "", t),
        workspaceid: session?.workspaceid ?? "",
        since: sinceOf(info.since),
        rank: failed ? RankError : RankWait,
        seen: false,
        actions: markPrimary([...(notice != null ? answerActions(notice) : []), goTo, laterAction(), ignoreAction()]),
    };
}

// The row of a notification that needs an answer and is no agent's question. One that only takes the developer
// somewhere offers Done next to Later, and counts as seen once read: going there from its button reads it.
function noticeItem(entry: MoltentermNotification): ToHandleItem {
    const answers = answerActions(entry);
    const goThere = checkGoThere(entry);
    const open: ToHandleAction = {
        id: "open",
        primary: false,
        labelKey: "boss.todo.open",
        disabled: false,
        run: { kind: "open", entry },
    };
    return {
        key: `notif:${entry.id}`,
        tone: entry.kind === "error" ? "error" : "waiting",
        notice: entry,
        lineFromNotice: true,
        name: "",
        line: {},
        place: "",
        workspaceid: entry.workspaceid ?? "",
        since: sinceOf(entry.updated ?? entry.time),
        rank: entry.kind === "error" ? RankError : RankWait,
        seen: goThere && !!entry.read,
        actions: markPrimary([
            ...answers,
            ...(answers.length === 0 ? [open] : []),
            ...(goThere ? [doneAction(entry)] : []),
            laterAction(),
            ignoreAction(),
        ]),
    };
}

// A pull request that waits for the developer's gesture (FR-BOSS-016): a conflict, changes requested, a branch behind its
// base, a merge GitHub blocks. A failing CI is the red card's (blocked by a failure), and a merge that waits only for
// checks that still run asks nothing of the developer yet.
export function waitsForAction(pr: ReviewPr): boolean {
    if (pr.draft) {
        return false;
    }
    if (needsRebase(pr) || pr.merge === "behind") {
        return true;
    }
    if ((pr.reviewdecision ?? "").toUpperCase() === "CHANGES_REQUESTED") {
        return true;
    }
    return pr.merge === "blocked" && pr.ci?.state !== "pending";
}

function unblockReason(pr: ReviewPr): TextRef {
    const rebase = rebaseReason(pr);
    if (rebase) {
        return { key: `reviews.merge.why.${rebase}`, vars: { base: pr.base ?? "" } };
    }
    if ((pr.reviewdecision ?? "").toUpperCase() === "CHANGES_REQUESTED") {
        return { key: "reviews.merge.why.changes" };
    }
    if (pr.merge === "behind") {
        return { key: "boss.todo.prBehind", vars: { base: pr.base ?? "" } };
    }
    return { key: "reviews.merge.why.rule" };
}

// The rows of a project's pull requests the developer waits on: a failing CI, a PR that waits for a gesture to unblock
// it, or a PR ready to merge. A pull request is in one state at a time, the gravest.
function prItems(answer: ReviewsAnswer, readied: ReadiedPrs): ToHandleItem[] {
    const rtn: ToHandleItem[] = [];
    const place = lastSegment(answer.dir);
    for (const pr of splitReviews(answer, readied).ready) {
        if (pr.ci?.state === "failure") {
            rtn.push(failedCiItem(answer.dir, pr, place));
            continue;
        }
        if (waitsForAction(pr)) {
            rtn.push(unblockItem(answer.dir, pr, place));
            continue;
        }
        if (mergeableNow(pr)) {
            rtn.push(readyItem(answer.dir, pr, place));
        }
    }
    return rtn;
}

// The buttons of a pull request's row: the Integration panel's door to it and the PR's page.
function prActions(dir: string, pr: ReviewPr): ToHandleAction[] {
    return [
        {
            id: "integration",
            primary: false,
            labelKey: "boss.todo.openIntegration",
            disabled: false,
            run: { kind: "integration", dir, number: pr.number },
        },
        {
            id: "pr",
            primary: false,
            labelKey: "boss.todo.seePr",
            disabled: !pr.url,
            run: { kind: "external", url: pr.url ?? "" },
        },
        laterAction(),
        ignoreAction(),
    ];
}

// The review answers the rows are built from (#2223): a project whose last reading failed keeps its last good answer, so
// that its pull requests do not leave and come back as news at every transient error. Other states (signed out, no
// repository) are answers of their own and replace it. The very same record when nothing changes.
export function keptReviewAnswers(
    kept: Record<string, ReviewsAnswer>,
    latest: Record<string, ReviewsAnswer>
): Record<string, ReviewsAnswer> {
    const next: Record<string, ReviewsAnswer> = {};
    let changed = Object.keys(kept ?? {}).length !== Object.keys(latest ?? {}).length;
    for (const [dir, answer] of Object.entries(latest ?? {})) {
        const before = kept?.[dir];
        next[dir] = answer?.state === "error" && before?.state === "ok" ? before : answer;
        changed ||= next[dir] !== before;
    }
    return changed ? next : kept;
}

// When the CI failed (#2223): the last end of a failing check, else the pull request's last update. A "Re-run CI" pushes
// no commit, so the update does not move: a second failure must still be a new episode, which the row's mark of the first
// one does not hold back.
export function ciFailureSince(pr: ReviewPr): number {
    let last = 0;
    for (const check of checksOf(pr.ci, "failure")) {
        const ms = Date.parse(check.completedat ?? "");
        if (Number.isFinite(ms) && ms > last) {
            last = ms;
        }
    }
    return last > 0 ? last : prSince(pr);
}

function failedCiItem(dir: string, pr: ReviewPr, place: string): ToHandleItem {
    const checks = checkNames(checksOf(pr.ci, "failure"));
    const line: TextRef = { key: "boss.todo.ciFailed", vars: { checks } };
    return {
        key: `ci:${dir}:${pr.number}`,
        tone: "error",
        notice: null,
        lineFromNotice: false,
        name: `#${pr.number}`,
        line,
        place,
        dir,
        since: ciFailureSince(pr),
        rank: RankError,
        seen: false,
        pr: { number: pr.number, title: pr.title ?? "", state: "blocked", reason: line },
        actions: markPrimary([
            {
                id: "failure",
                primary: false,
                labelKey: "boss.todo.seeFailure",
                disabled: false,
                run: { kind: "integration", dir, number: pr.number },
            },
            {
                id: "rerun",
                primary: false,
                labelKey: "boss.todo.rerunCi",
                disabled: false,
                run: { kind: "rerun", dir, number: pr.number },
            },
            laterAction(),
            ignoreAction(),
        ]),
    };
}

function unblockItem(dir: string, pr: ReviewPr, place: string): ToHandleItem {
    const line = unblockReason(pr);
    return {
        key: `unblock:${dir}:${pr.number}`,
        tone: "waiting",
        notice: null,
        lineFromNotice: false,
        name: `#${pr.number}`,
        line,
        place,
        dir,
        since: prSince(pr),
        rank: RankWait,
        seen: false,
        pr: { number: pr.number, title: pr.title ?? "", state: "waiting", reason: line },
        actions: markPrimary(prActions(dir, pr)),
    };
}

function readyItem(dir: string, pr: ReviewPr, place: string): ToHandleItem {
    return {
        key: `ready:${dir}:${pr.number}`,
        tone: "success",
        notice: null,
        lineFromNotice: false,
        name: `#${pr.number}`,
        line: { text: pr.title ?? "" },
        place,
        dir,
        since: prSince(pr),
        rank: RankReady,
        seen: false,
        pr: { number: pr.number, title: pr.title ?? "", state: "ready", reason: { key: "boss.todo.prReady" } },
        actions: markPrimary(prActions(dir, pr)),
    };
}

// The row that stands for a card of pull requests (FR-BOSS-016): the card's own buttons, one place to open and, when the
// card holds failing CI, one button that reruns them. It is as new as its newest item, and as grave as its gravest.
function cardItem(group: PrGroup, marks: CardMarks): ToHandleItem {
    const members = sortMembers(group.members);
    const failing = members.filter((member) => member.pr?.state === "blocked");
    const news = cardNews(members, marks?.[group.cardKey], marks?.[siblingKeyOf(group.cardKey)]);
    const lead = members[0];
    const actions: ToHandleAction[] = [
        {
            id: "integration",
            primary: false,
            labelKey: "boss.todo.openIntegration",
            disabled: false,
            run: { kind: "integration", dir: group.dir, number: lead.pr?.number ?? 0 },
        },
    ];
    if (failing.length > 0) {
        actions.push({
            id: "rerunall",
            primary: false,
            labelKey: "boss.group.notes.rerunFailed",
            labelVars: { count: failing.length },
            disabled: false,
            run: { kind: "rerunall", dir: group.dir, numbers: failing.map((member) => member.pr.number) },
        });
    }
    actions.push(laterAction());
    return {
        key: group.cardKey,
        tone: group.kind === "prMerge" ? "success" : failing.length > 0 ? "error" : "waiting",
        notice: null,
        lineFromNotice: false,
        name: "",
        line: { key: `boss.group.notes.${group.kind}` },
        place: lastSegment(group.dir),
        dir: group.dir,
        since: Math.max(...members.map((member) => member.since)),
        rank: Math.min(...members.map((member) => member.rank)),
        seen: news.length === 0,
        actions: markPrimary(actions),
        card: { kind: group.kind, dir: group.dir, members, news },
    };
}

function handoffAction(requestid: string, id: string, decision: AgentHandoffDecision): ToHandleAction {
    return {
        id,
        primary: false,
        labelKey: `boss.todo.handoff.${id}`,
        disabled: false,
        run: { kind: "handoff", requestid, decision },
    };
}

// The row of a request to hand work from one agent to another. It answers through the route the request's notification
// answers through, so that notification is consumed here and does not come again as a row of its own. Refuse is the
// notification's Block: the pair stays refused until the developer lifts it from the terminal's connections menu.
function handoffItem(
    request: PendingHandoff,
    notifications: MoltentermNotification[],
    consumed: Set<string>
): ToHandleItem {
    const key = AgentHandoffNotificationKeyPrefix + request.requestid;
    for (const entry of notifications) {
        if (entry.key === key) {
            consumed.add(entry.id);
        }
    }
    const brief: PendingHandoffBrief = request.brief ?? { goal: request.goal ?? "" };
    return {
        key: `handoff:${request.requestid}`,
        tone: "waiting",
        notice: null,
        lineFromNotice: false,
        name: request.from ?? "",
        line: { text: request.goal ?? "" },
        place: "",
        since: sinceOf(request.createdat),
        rank: RankWait,
        seen: false,
        actions: markPrimary([
            handoffAction(request.requestid, "once", "once"),
            handoffAction(request.requestid, "always", "always"),
            handoffAction(request.requestid, "refuse", "block"),
            {
                id: "brief",
                primary: false,
                labelKey: "boss.todo.handoff.brief",
                disabled: false,
                run: { kind: "brief" },
            },
        ]),
        handoff: {
            requestid: request.requestid,
            from: request.from ?? "",
            to: request.to ?? "",
            fromPlace: request.fromworkspace || request.fromproject || "",
            toPlace: request.toworkspace || request.toproject || "",
            goal: request.goal ?? "",
            files: (brief.files ?? []).map((file) => ({
                name: lastSegment(file.path) || file.path,
                detail: file.lines ? `${file.path}:${file.lines}` : file.path,
            })),
            links: (brief.links ?? []).map((link) => ({ name: link.title || link.url || "", detail: link.url ?? "" })),
            brief,
        },
    };
}

// What the developer has not looked at yet comes before what they have.
function byUrgency(a: ToHandleItem, b: ToHandleItem): number {
    return (
        Number(a.seen) - Number(b.seen) ||
        a.rank - b.rank ||
        (a.since || Infinity) - (b.since || Infinity) ||
        (a.key < b.key ? -1 : 1)
    );
}

// Every row of the To handle tab, most urgent first. The info rows (agents that are done) carry no action and no count.
export function buildToHandle(input: ToHandleInput): ToHandleList {
    const consumed = new Set<string>();
    const handoffs = (input.handoffs ?? []).map((request) => handoffItem(request, input.notifications ?? [], consumed));
    const agents = attentionAgents(input.states).map((info) => agentItem(info, input, consumed));
    const notices = (input.notifications ?? [])
        .filter((entry) => checkNeedsAnswer(entry) && !consumed.has(entry.id))
        .map(noticeItem);
    const answered = Object.values(input.answers ?? {}).filter((answer) => answer?.state === "ok");
    const prs = answered
        .flatMap((answer) => prItems(answer, input.readied))
        .filter((item) => !checkRowHandled(input.handled, item));
    // A pull request set aside with Later is out of its card; the card itself can be set aside as a whole.
    const setAside = prs.filter((item) => input.parked?.[item.key] === true);
    const groups = prGroupsOf(prs.filter((item) => input.parked?.[item.key] !== true));
    // One card per kind of wait and place once it holds two pull requests or more, and for good once it did: a place that
    // holds one only ever keeps its row on its own (FR-BOSS-016, AC-6).
    const prRows = groups.flatMap((group) =>
        group.members.length >= 2 || input.cards?.[group.cardKey]?.grouped === true
            ? [cardItem(group, input.cards)]
            : group.members
    );
    const all = [...handoffs, ...agents, ...notices, ...prRows].filter((item) => !checkRowHandled(input.handled, item));
    const items = all.filter((item) => input.parked?.[item.key] !== true).sort(byUrgency);
    const info: InfoItem[] = Object.values(input.states?.states ?? {})
        .filter((state) => state?.state === "done")
        .map((state) => ({
            key: `done:${state.blockid}`,
            name: agentCallName(state),
            place: workspaceShownName(sessionOf(input.sessions, state.blockid)?.workspacename ?? "", t),
            workspaceid: sessionOf(input.sessions, state.blockid)?.workspaceid ?? "",
            tabid: state.tabid ?? "",
            blockid: state.blockid,
            sessionid: sessionOf(input.sessions, state.blockid)?.id ?? "",
            since: sinceOf(state.since),
            line: { key: "boss.todo.infoDone" },
        }))
        .filter((item) => !checkRowHandled(input.handled, infoHandledRow(item)));
    return {
        items,
        info,
        parked: all.length - items.length + setAside.length,
        parkedKeys: [...all, ...setAside].filter((item) => input.parked?.[item.key] === true).map((item) => item.key),
        groups,
        loadedDirs: answered.map((answer) => answer.dir),
    };
}

// What a row is called and what it says, in the user's language: the card, the comm screen and the hover card all read
// the row through these.
export function toHandleName(item: ToHandleItem): string {
    return item.name !== "" ? item.name : item.notice != null ? notificationTitle(item.notice) : "";
}

export function toHandleLineText(item: ToHandleItem): string {
    if (item.lineFromNotice && item.notice != null) {
        return notificationMessage(item.notice);
    }
    // A card says its kind of wait, in the singular while it holds one item.
    if (item.card != null) {
        return tCount(item.line.key, item.card.members.length);
    }
    return item.line.key != null ? t(item.line.key, item.line.vars) : (item.line.text ?? "");
}

// The row's own sentence, as the comm screen's caption and the hover card say it (FR-BOSS-007, AC11): an agent that
// waits or stopped is a sentence by itself, any other row is its line with the name it is about.
export function toHandleHeadline(item: ToHandleItem): string {
    const name = toHandleName(item);
    const line = toHandleLineText(item);
    if (item.key.startsWith("agent:") && !item.lineFromNotice) {
        return line;
    }
    if (item.card != null) {
        return line;
    }
    if (item.key.startsWith("ci:") || item.key.startsWith("ready:") || item.key.startsWith("unblock:")) {
        return name ? `${line} (${name})` : line;
    }
    return name && line ? `${name}: ${line}` : name || line;
}

// The hover card's row for a row To handle: what the badge counts, listed (FR-BOSS-001, AC7).
export function peekRowOf(item: ToHandleItem): PeekWaitingRow {
    const agent = item.key.startsWith("agent:");
    return {
        id: item.key,
        name: toHandleName(item),
        workspace: item.place,
        tone: item.tone,
        line: agent ? agentStateLabel(item.tone === "error" ? "error" : "waiting") : toHandleLineText(item),
    };
}

// The badge counts what the developer has to do, never the info rows, the rows set aside or the ones they already
// acted on (seen, #1938).
export function toHandleBadge(list: ToHandleList): Badge {
    const items = (list?.items ?? []).filter((item) => !item.seen);
    return {
        count: items.length,
        text: badgeCount(items.length),
        tone: items.some((item) => item.tone === "error") ? "error" : "waiting",
    };
}
