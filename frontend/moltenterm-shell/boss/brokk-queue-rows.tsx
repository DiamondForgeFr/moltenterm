// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The lines of the Queue view (FR-MC-055, #2986): a task that waits, a launch that waits for the developer, and what runs now.
// They draw what the view gives them; the order, the words and the moves are brokk-queue-model.ts, -drag.ts and -change.ts.
// A task is a flat row divided by the panel's hairlines (no card in the card): its handle, its seat (round for an agent that
// will sit down, square for a place of heavy work, the number of its place inside), its ticket, when it should start, the
// project and kind, the priority it holds from, and the one sentence that says why when its place is not obvious.

import {
    ArrowDown,
    ArrowUp,
    Bot,
    Cpu,
    FlaskConical,
    GitPullRequest,
    GripVertical,
    Hammer,
    Terminal,
    UserRound,
} from "lucide-react";
import type { KeyboardEvent as ReactKeyEvent } from "react";
import { AgentMini } from "../agent-queue/agent-mini";
import { failureText, QueueErrorCode, QueueLaunch } from "../agent-queue/agent-queue-model";
import { FailureActions, RemoveAsk, useLaunchControls } from "../agent-queue/launch-controls";
import { useT } from "../i18n/i18n";
import { NumberLink } from "../reviews/reviews-number-link";
import { StateMark } from "../state-mark";
import { MoltenButton } from "../suite/button";
import { Tag } from "../suite/labels";
import type { SuiteIcon } from "../suite/suite";
import { RunningAgent, RunningView, type Glyph, type ViewRow } from "./brokk-queue-model";
import type { HandleProps } from "./use-row-drag";

const GlyphIcons: Record<Glyph, SuiteIcon> = {
    agent: Bot,
    ci: GitPullRequest,
    build: Hammer,
    tests: FlaskConical,
    command: Terminal,
};

export function KindGlyph({ glyph }: { glyph: Glyph }) {
    const Icon = GlyphIcons[glyph];
    return <Icon className="mt-qv-kind" aria-hidden />;
}

export function ProjectDot({ color }: { color: string }) {
    return <i className="mt-qv-dot" aria-hidden style={{ background: color || "var(--mt-text-3)" }} />;
}

type SeatKind = "agent" | "slot" | "held";

export function QueueSeat({ kind, children }: { kind: SeatKind; children?: React.ReactNode }) {
    const t = useT();
    const label =
        kind === "held" ? t("queue.row.held") : kind === "agent" ? t("queue.row.agentSeat") : t("queue.row.slotSeat");
    return (
        <span className="mt-qv-seat" data-seat={kind} data-testid="queue-seat" data-tip={label} aria-hidden>
            {children}
        </span>
    );
}

function TaskTitle({ view }: { view: ViewRow }) {
    const t = useT();
    const ticket =
        view.ticket > 0 ? (
            <NumberLink
                kind="ticket"
                number={view.ticket}
                url={view.ticketUrl}
                className="mt-qv-link"
                title={t("queue.row.ticket", { ticket: view.ticket })}
                testId="queue-ticket"
            >
                <b>#{view.ticket}</b>
                {view.title !== "" ? ` ${view.title}` : ""}
            </NumberLink>
        ) : null;
    if (view.job === "") {
        return <>{ticket}</>;
    }
    return (
        <>
            <span className="mt-qv-job">{ticket != null ? `${view.job} ·` : view.job}</span>
            {ticket}
        </>
    );
}

function Eta({ view }: { view: ViewRow }) {
    if (view.eta.text === "") {
        return null;
    }
    const Icon = view.eta.tone === "dep" ? null : view.seat === "slot" ? Cpu : UserRound;
    return (
        <span className="mt-qv-eta" data-tone={view.eta.tone} data-testid="queue-eta">
            {Icon != null ? <Icon size={11} aria-hidden /> : null}
            {view.eta.text}
        </span>
    );
}

function PriorityTag({ view }: { view: ViewRow }) {
    const tag = view.tag;
    return (
        <Tag
            className={tag.tone === "none" ? "mt-qv-tag-none" : undefined}
            data-testid="queue-tag"
            data-rank={tag.rank}
        >
            {tag.rank > 0 ? <span className="mt-qv-rk">{tag.rank}</span> : null}
            {tag.label}
        </Tag>
    );
}

// How far a proposed order would move the task: an arrow and the number of places.
function MoveMark({ places }: { places: number }) {
    if (places === 0) {
        return null;
    }
    const Icon = places > 0 ? ArrowUp : ArrowDown;
    return (
        <span className="mt-qv-mv" data-down={places < 0 ? "" : undefined} data-testid="queue-move">
            <Icon size={11} aria-hidden />
            {Math.abs(places)}
        </span>
    );
}

export type RowDragState = {
    // This row is the one in hand, and how far the pointer took it; hint is what dropping it here would do.
    dragging: boolean;
    dy: number;
    hint: string;
    refused: boolean;
};

export const NoDrag: RowDragState = { dragging: false, dy: 0, hint: "", refused: false };

export function QueueRowItem({
    view,
    name,
    flash,
    places,
    drag,
    handle,
    movable,
    onKey,
}: {
    view: ViewRow;
    // What the task is called to assistive technology: "#418" or "Local CI".
    name: string;
    flash: boolean;
    // The places a proposed order would move it (positive up), 0 outside a proposal.
    places: number;
    drag: RowDragState;
    handle: HandleProps;
    movable: boolean;
    onKey: (e: ReactKeyEvent<HTMLElement>) => void;
}) {
    const t = useT();
    const seat: SeatKind = view.seat;
    return (
        <div
            className="mt-qv-row"
            data-testid="queue-row"
            data-row-id={view.id}
            data-flash={flash ? "" : undefined}
            data-drag={drag.dragging ? "" : undefined}
            style={drag.dragging ? { transform: `translateY(${drag.dy}px)` } : undefined}
        >
            {movable ? (
                <MoltenButton
                    type="button"
                    variant="icon"
                    size="sm"
                    className="mt-qv-grip"
                    aria-label={t("queue.row.grip", { name })}
                    aria-describedby={undefined}
                    data-tip={t("queue.row.gripHelp")}
                    data-testid="queue-grip"
                    data-grip-id={view.id}
                    {...handle}
                    onKeyDown={onKey}
                >
                    <GripVertical size={12} aria-hidden />
                </MoltenButton>
            ) : (
                <span className="mt-qv-grip-none" aria-hidden />
            )}
            <QueueSeat kind={seat}>{view.position > 0 ? view.position : null}</QueueSeat>
            <div className="min-w-0">
                <div className="mt-qv-l1">
                    <KindGlyph glyph={view.glyph} />
                    <span className="mt-qv-title">
                        <TaskTitle view={view} />
                    </span>
                    <MoveMark places={places} />
                    <Eta view={view} />
                </div>
                <div className="mt-qv-l2">
                    <span className="mt-qv-project">
                        <ProjectDot color={view.project.color} />
                        {view.project.name}
                    </span>
                    {view.who !== "" ? <span className="mt-qv-who">· {view.who}</span> : null}
                    <PriorityTag view={view} />
                </div>
                {view.why !== "" ? (
                    <div className="mt-qv-l3" data-testid="queue-why">
                        {view.why}
                    </div>
                ) : null}
            </div>
            {drag.dragging && drag.hint !== "" ? (
                <div
                    className="mt-qv-drophint"
                    role="status"
                    data-refused={drag.refused ? "" : undefined}
                    data-testid="queue-drop-hint"
                >
                    {drag.hint}
                </div>
            ) : null}
        </div>
    );
}

// A launch that did not start waits for the developer, apart from the order: why, and what he can do (the buttons of the
// launch's own card in the Agents view).
export function HeldRow({ view, launch }: { view: ViewRow; launch: QueueLaunch }) {
    const t = useT();
    const controls = useLaunchControls(launch);
    const reason =
        launch != null
            ? failureText(launch)
            : failureText({
                  errorcode: view.row.errorcode as QueueErrorCode,
                  branch: view.row.branch,
                  provider: view.row.provider,
                  agentname: "",
              });
    return (
        <div className="mt-qv-row" data-testid="queue-held" data-row-id={view.id}>
            <span className="mt-qv-grip-none" aria-hidden />
            <QueueSeat kind="held">!</QueueSeat>
            <div className="min-w-0">
                <div className="mt-qv-l1">
                    <KindGlyph glyph={view.glyph} />
                    <span className="mt-qv-title">
                        <TaskTitle view={view} />
                    </span>
                    <Tag tone="danger">{t("agentQueue.failed.title")}</Tag>
                </div>
                <div className="mt-qv-l2">
                    <span className="mt-qv-project">
                        <ProjectDot color={view.project.color} />
                        {view.project.name}
                    </span>
                    {view.who !== "" ? <span className="mt-qv-who">· {view.who}</span> : null}
                </div>
                <div className="mt-qv-l3" data-tone="blocked" data-testid="queue-held-reason">
                    {reason}
                </div>
                {controls.problem !== "" ? (
                    <div className="mt-qv-l3" data-tone="blocked" role="status">
                        {controls.problem}
                    </div>
                ) : null}
                <RemoveAsk controls={controls} />
                {launch != null && !controls.asking ? (
                    <div className="mt-qv-acts">
                        <FailureActions launch={launch} controls={controls} variant="link" remove />
                    </div>
                ) : null}
            </div>
        </div>
    );
}

export function RunningAgentRow({ agent, onGo }: { agent: RunningAgent; onGo: () => void }) {
    const t = useT();
    return (
        <div className="mt-qv-run" data-testid="queue-running-agent">
            <AgentMini name={agent.name} mark={agent.mark} />
            <div className="min-w-0">
                <div className="mt-qv-run-l1">
                    <span className="mt-qv-run-name">{agent.name}</span>
                    {agent.tool !== "" ? <span className="mt-qv-run-tool">{agent.tool}</span> : null}
                    <span className="mt-qv-run-state">{agent.stateText}</span>
                </div>
                <div className="mt-qv-run-l2">
                    <ProjectDot color={agent.color} />
                    <span className="mt-qv-run-title">
                        {agent.ticket > 0 ? <b>#{agent.ticket}</b> : null}
                        {agent.title !== "" ? ` ${agent.title}` : ""}
                    </span>
                    {agent.canShow ? (
                        <MoltenButton
                            type="button"
                            variant="link"
                            tone="accent"
                            size="sm"
                            className="whitespace-nowrap"
                            data-testid="queue-running-go"
                            onClick={onGo}
                        >
                            {t("boss.card.goTo")}
                        </MoltenButton>
                    ) : null}
                </div>
            </div>
        </div>
    );
}

export function HeavyRunRow({ run }: { run: RunningView }) {
    return (
        <div className="mt-qv-run" data-testid="queue-running-run">
            <span className="mt-qv-run-slot">
                <StateMark kind="running" />
            </span>
            <div className="min-w-0">
                <div className="mt-qv-run-l1">
                    <span className="mt-qv-run-kind">
                        <KindGlyph glyph={run.glyph} />
                        {run.title}
                    </span>
                    {run.age !== "" ? <span className="mt-qv-run-age">{run.age}</span> : null}
                </div>
                <div className="mt-qv-run-l2">
                    <ProjectDot color={run.project.color} />
                    <span className="mt-qv-run-title">{run.detail}</span>
                </div>
            </div>
        </div>
    );
}
