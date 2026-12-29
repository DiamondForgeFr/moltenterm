// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The lines of Brokk's Agents panel (FR-BOSS-009, AC121 to AC125, #2091): a workspace's head, a main agent on two lines and
// its sub-agents on one. They are the lines of one tree (role="tree"): the panel owns the open and folded state and the
// keyboard, these draw what they are given. Every text comes through a key, every colour is a token.

import { cn } from "@/util/util";
import { ChevronDown, ChevronRight } from "lucide-react";
import { ReactNode } from "react";
import { AgentMini } from "../agent-queue/agent-mini";
import { useArrival } from "../agent-queue/agent-queue-hooks";
import { useT, useTCount } from "../i18n/i18n";
import { StateMark } from "../state-mark";
import { MoltenButton } from "../suite/button";
import { GroupHeader } from "../suite/group-header";
import { DominoLoader } from "../suite/suite";
import type { CardRow } from "./boss-card-model";
import { agentKey, subKey, wsKey } from "./brokk-agents-keys";
import {
    BucketMarks,
    headCounts,
    shownCounts,
    type MainAgent,
    type ShownMain,
    type SubLine,
    type WorkspaceEntry,
} from "./brokk-agents-model";
import { highlight } from "./brokk-agents-search";
import type { BrokkActions } from "./use-brokk-actions";

// The attributes the tree's keyboard reads on each line: its key, the session it leads to and whether that can be shown.
export const ItemKeyAttr = "data-ag-key";
export const GoAttr = "data-ag-go";
export const CanShowAttr = "data-ag-canshow";

// The found words of a text, marked. A text with none is the text.
export function Highlight({ text, query }: { text: string; query: string }) {
    const pieces = highlight(text, query);
    if (pieces.every((p) => !p.hit)) {
        return <>{text}</>;
    }
    return (
        <>
            {pieces.map((p, i) =>
                p.hit ? (
                    <mark key={i} className="mt-ag-mark" data-testid="brokk-agents-mark">
                        {p.text}
                    </mark>
                ) : (
                    <span key={i}>{p.text}</span>
                )
            )}
        </>
    );
}

export type RowsCtx = {
    query: string;
    actions: BrokkActions;
    // The line that holds the tab stop, and the first result of a search (Enter goes to it).
    tabKey: string;
    hitKey: string;
    onFocusItem: (key: string) => void;
};

// The place of a chevron on a line that has nothing under it, so that every portrait stands in the same column.
function ChevronSpace() {
    return <span className="mt-ag-chev" aria-hidden data-none="" />;
}

function Chevron({ open, label, onClick }: { open: boolean; label: string; onClick: () => void }) {
    const Icon = open ? ChevronDown : ChevronRight;
    return (
        <MoltenButton
            type="button"
            variant="icon"
            size="sm"
            className="mt-ag-chev min-w-0 p-0"
            tabIndex={-1}
            aria-label={label}
            aria-expanded={open}
            data-testid="brokk-agent-subs-toggle"
            onClick={(e) => {
                e.stopPropagation();
                onClick();
            }}
        >
            <Icon aria-hidden />
        </MoltenButton>
    );
}

function GoLink({ row, actions, hit }: { row: CardRow; actions: BrokkActions; hit: boolean }) {
    const t = useT();
    const busy = actions.busyId === row.id;
    const label = hit ? t("boss.agents.goToFirst") : t(row.shown ? "boss.card.goTo" : "boss.card.showIt");
    const aria = t(row.shown ? "boss.card.goToName" : "boss.card.showItName", { name: row.name });
    return (
        <MoltenButton
            type="button"
            variant="link"
            tone="accent"
            size="sm"
            className="mt-ag-go whitespace-nowrap"
            tabIndex={-1}
            disabled={busy || !row.canShow}
            data-tip={row.canShow ? undefined : row.blockedTitle}
            aria-label={aria}
            data-testid="boss-card-go"
            data-go
            onClick={(e) => {
                e.stopPropagation();
                if (row.canShow) {
                    actions.goToSession(row.id, row.id);
                }
            }}
        >
            {busy ? <DominoLoader className="mr-1" /> : null}
            {label}
        </MoltenButton>
    );
}

// While a search or a filter is on, the head counts what it still shows, and the launches in line are not listed (nor counted).
function Counts({ entry, mains, searching }: { entry: WorkspaceEntry; mains: ShownMain[]; searching: boolean }) {
    const t = useT();
    const counts = searching ? shownCounts(mains) : headCounts(entry);
    return (
        <span className="mt-ag-cnts" data-testid="brokk-agents-ws-counts">
            {counts.map(({ bucket, count }) => (
                <span key={bucket} data-bucket={bucket} data-testid={`brokk-agents-ws-count-${bucket}`}>
                    <StateMark kind={BucketMarks[bucket]} />
                    {bucket === "idle" ? t("boss.agents.idleCount", { count }) : count}
                </span>
            ))}
            {!searching && entry.waiting.length > 0 ? (
                <span data-testid="brokk-agents-ws-inline">
                    {t("boss.agents.inLine", { count: entry.waiting.length })}
                </span>
            ) : null}
        </span>
    );
}

// The head of a workspace (AC121): its colour is the place, its name and "this workspace", then what is in each state. A
// workspace with nothing to look at says how many rest. The head is the toggle of its fold.
export function WorkspaceHead({
    entry,
    mains,
    query,
    open,
    searching,
    tabbable,
    ctx,
    onToggle,
}: {
    entry: WorkspaceEntry;
    mains: ShownMain[];
    query: string;
    open: boolean;
    searching: boolean;
    tabbable: boolean;
    ctx: RowsCtx;
    onToggle: () => void;
}) {
    const t = useT();
    const key = wsKey(entry.id);
    return (
        <GroupHeader
            form="row"
            className={cn("mt-ag-wsh", !entry.active && "is-idle")}
            role="treeitem"
            aria-level={1}
            aria-expanded={open}
            tabIndex={tabbable ? 0 : -1}
            data-testid="boss-card-group"
            data-group={entry.id}
            data-active={entry.active ? "" : undefined}
            {...{ [ItemKeyAttr]: key }}
            onFocus={() => ctx.onFocusItem(key)}
            onClick={searching ? undefined : onToggle}
            mark={
                <>
                    <span className="mt-ag-chev" aria-hidden>
                        {open ? <ChevronDown /> : <ChevronRight />}
                    </span>
                    <i
                        className="mt-ag-wsd"
                        aria-hidden
                        data-testid="workspace-dot"
                        style={{ background: entry.color || "var(--mt-text-3)" }}
                    />
                </>
            }
            title={
                <span className="mt-ag-wsname" data-testid="workspace-name">
                    <span className="truncate">
                        <Highlight text={entry.title} query={query} />
                    </span>
                    {entry.current ? (
                        <span className="mt-ag-cur" data-testid="brokk-agents-current">
                            · {t("boss.agents.thisWorkspace")}
                        </span>
                    ) : null}
                </span>
            }
            actions={<Counts entry={entry} mains={mains} searching={searching} />}
        />
    );
}

function StateText({ bucket, children }: { bucket: string; children: ReactNode }) {
    return (
        <span className="mt-ag-state" data-bucket={bucket} data-testid="boss-card-state">
            {children}
        </span>
    );
}

function SubRow({
    sub,
    main,
    query,
    hit,
    ctx,
}: {
    sub: SubLine;
    main: MainAgent;
    query: string;
    hit: boolean;
    ctx: RowsCtx;
}) {
    const t = useT();
    const key = subKey(sub.key);
    const busy = ctx.actions.busyId === sub.goId;
    return (
        <li role="none">
            <div
                role="treeitem"
                aria-level={3}
                tabIndex={ctx.tabKey === key ? 0 : -1}
                className="mt-ag-sub"
                data-hit={hit ? "" : undefined}
                data-bucket={sub.bucket}
                data-testid="brokk-agent-sub"
                data-tip={sub.tip || t("boss.agents.subTipOf", { task: sub.title || sub.who, name: main.row.name })}
                {...{ [ItemKeyAttr]: key, [GoAttr]: sub.goId, [CanShowAttr]: sub.canShow ? "true" : "false" }}
                onFocus={() => ctx.onFocusItem(key)}
                onClick={() => sub.canShow && !busy && ctx.actions.goToSession(sub.goId, sub.goId)}
            >
                <StateMark kind={sub.mark} />
                <span className="mt-ag-sub-name" data-testid="brokk-agent-sub-name">
                    {sub.who ? (
                        <span className="mt-ag-who">
                            <Highlight text={sub.who} query={query} />{" "}
                        </span>
                    ) : null}
                    {sub.ticket > 0 ? (
                        <b>
                            <Highlight text={`#${sub.ticket}`} query={query} />
                        </b>
                    ) : null}
                    {sub.ticket > 0 && sub.title ? " " : null}
                    <Highlight text={sub.title} query={query} />
                </span>
                <StateText bucket={sub.bucket}>{sub.stateText}</StateText>
            </div>
        </li>
    );
}

// A main agent on two lines (AC124): its portrait with the state on its edge, its first name, its tool and its state, then
// its ticket and title, how many sub-agents it has (or the one that failed) and "Go to" under the pointer. A failed agent
// says why under them. launchId: the queued launch this agent was started from (#2995): its row was the launch's a moment ago.
export function MainRow({
    shown,
    open,
    launchId,
    ctx,
    onToggle,
}: {
    shown: ShownMain;
    open: boolean;
    launchId?: string;
    ctx: RowsCtx;
    onToggle: () => void;
}) {
    const t = useT();
    const tc = useTCount();
    const arrival = useArrival(launchId);
    const { main, subs } = shown;
    const row = main.row;
    const key = agentKey(main.key);
    const hit = ctx.hitKey === key;
    const hasSubs = main.subs.length > 0;
    const busy = ctx.actions.busyId === row.id;
    const query = ctx.query;
    return (
        <li role="none" data-motion-key={launchId ?? main.key}>
            <div
                role="treeitem"
                aria-level={2}
                aria-expanded={hasSubs ? open : undefined}
                tabIndex={ctx.tabKey === key ? 0 : -1}
                className={cn("mt-ag-row", arrival && "mt-q-arrived")}
                data-hit={hit ? "" : undefined}
                data-bucket={main.bucket}
                data-state={row.state}
                data-session={row.id}
                data-testid="brokk-agent-row"
                data-tip={main.tip || undefined}
                {...{ [ItemKeyAttr]: key, [GoAttr]: row.id, [CanShowAttr]: row.canShow ? "true" : "false" }}
                onFocus={() => ctx.onFocusItem(key)}
                onClick={() => row.canShow && !busy && ctx.actions.goToSession(row.id, row.id)}
            >
                {hasSubs ? (
                    <Chevron
                        open={open}
                        label={t(open ? "boss.agents.hideSubs" : "boss.agents.showSubs", { name: row.name })}
                        onClick={onToggle}
                    />
                ) : (
                    <ChevronSpace />
                )}
                <AgentMini
                    name={row.name}
                    mark={main.mark}
                    arrival={arrival}
                    heat={main.bucket === "failed" ? "blocked" : undefined}
                />
                <div className="mt-ag-body">
                    <div className="mt-ag-l1">
                        <span className="mt-ag-nm" data-testid="boss-card-name">
                            <Highlight text={row.name} query={query} />
                        </span>
                        {row.agentName ? (
                            <span className="mt-ag-cli" data-testid="brokk-agent-cli">
                                <Highlight text={row.agentName} query={query} />
                            </span>
                        ) : null}
                        <StateText bucket={main.bucket}>{main.stateText}</StateText>
                    </div>
                    <div className="mt-ag-l2">
                        <span className="mt-ag-tk" data-testid="boss-card-project">
                            {main.ticket > 0 ? (
                                <b>
                                    <Highlight text={`#${main.ticket}`} query={query} />
                                </b>
                            ) : null}
                            {main.ticket > 0 && main.title ? " " : null}
                            <Highlight text={main.title} query={query} />
                        </span>
                        {main.subAlert != null ? (
                            <span
                                className="mt-ag-subn"
                                data-bucket={main.subAlert.bucket}
                                data-testid="brokk-agent-subs-alert"
                            >
                                {main.subAlert.text}
                            </span>
                        ) : hasSubs ? (
                            <span className="mt-ag-subn" data-testid="brokk-agent-subs-count">
                                {tc("boss.agents.subs", main.subs.length, { count: main.subs.length })}
                            </span>
                        ) : null}
                        <GoLink row={row} actions={ctx.actions} hit={hit} />
                    </div>
                    {main.why ? (
                        <div className="mt-ag-why" data-testid="brokk-agent-why">
                            {main.why}
                        </div>
                    ) : null}
                </div>
            </div>
            {hasSubs && open ? (
                <ul role="group" className="mt-ag-subs" data-testid="brokk-agent-subs">
                    {subs.map((sub) => (
                        <SubRow
                            key={sub.key}
                            sub={sub}
                            main={main}
                            query={query}
                            hit={shown.subHits.has(sub.key)}
                            ctx={ctx}
                        />
                    ))}
                </ul>
            ) : null}
        </li>
    );
}
