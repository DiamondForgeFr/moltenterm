// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The agents at work as the dashboard draws them (FR-SHELL-018, #2418, #2441, #2502): the main agent's sub-agents (the
// main agent is the hero), each with the ticket it works on, a short title, its tier, model, effort and duration and
// its first name, eight at a time, then one quiet line for the finished, stopped and failed ones. One that waits for the
// developer's answer comes first and says so (#3211). A sub-agent that waits on its own tests or build stays at the top and
// says what for: the job in plain words, how long it runs and its tier as a chip. Each row is an end of the lines the
// milestone draws to it.

import { CSSProperties, useState } from "react";
import { jobLine, subagentTaskTitle, waitingWords } from "../activity/job-words";
import { useT, useTCount } from "../i18n/i18n";
import { StateMark } from "../state-mark";
import { EmptyLine } from "../suite/empty-line";
import { ago, duration } from "../time-format";
import { useBlockMore } from "./companion-block";
import { capList } from "./companion-flow-model";
import { agentEnd, certainTicket, heatOf, subagentTicket, subagentTickets } from "./companion-milestone-model";
import { CompanionSubagent, CompanionView, subagentSince } from "./companion-model";
import type { AgentLinkMarks } from "./companion-recap";
import { finishedSubagents, type AgentRow } from "./companion-recap-model";

// A sub-agent's task without the ticket number it starts with: the number has its own place on the row.
export function shortTask(description: string): string {
    return subagentTaskTitle(description);
}

function endAttrsOf(row: AgentRow, marks: AgentLinkMarks) {
    const end = agentEnd(row.id);
    return {
        "data-link-end": end,
        "data-linked": marks?.ends?.has(end) ? "" : undefined,
        "data-link-hot": marks?.hot?.has(end) ? "" : undefined,
        "data-heat": marks?.heat?.(row),
        "data-depth": row.depth > 0 ? row.depth : undefined,
        style: row.depth > 0 ? ({ "--mt-cwork-sub-depth": row.depth } as CSSProperties) : undefined,
    };
}

function SubAgent({
    row,
    sub,
    marks,
    now,
    ticket,
}: {
    row: AgentRow;
    sub: CompanionSubagent;
    marks: AgentLinkMarks;
    now: number;
    ticket: number;
}) {
    const t = useT();
    const title = shortTask(sub?.description ?? "") || sub?.kind || row.name;
    const since = subagentSince(sub);
    const age = since ? duration(now - since, "coarse") : "";
    const tip = sub?.description || row.name;
    const heading = (
        <span className="mt-cwork-sub-title truncate" data-tip={tip}>
            {ticket > 0 ? <span className="mt-cwork-sub-id">{`#${ticket}`}</span> : null}
            {title}
        </span>
    );
    if (row.waiting) {
        const job = row.job;
        const background = [sub?.background ? t("companion.agents.background") : "", age].filter((s) => !!s);
        const jobAge = job != null && job.since > 0 ? duration(now - job.since, "coarse") : "";
        return (
            <li
                className="mt-cwork-end mt-cwork-sub-row mt-cwork-sub-waiting"
                data-testid="companion-subagent"
                data-waiting=""
                {...endAttrsOf(row, marks)}
            >
                <span className="mt-cwork-mark">
                    <StateMark kind={heatOf(row.state)} />
                </span>
                <span className="mt-cwork-sub-body">
                    <span className="mt-cwork-sub-line">
                        {heading}
                        <span className="mt-cwork-sub-state" data-testid="companion-subagent-age">
                            {background.join(" · ")}
                        </span>
                    </span>
                    <span className="mt-cwork-sub-line" data-tip={row.configTitle || undefined}>
                        <span className="mt-cwork-sub-wait" data-testid="companion-subagent-job">
                            <span className="mt-cwork-sub-waits">{waitingWords(t, job?.category ?? null)}</span>
                            {job != null ? <span className="mt-cwork-sub-job">{jobLine(t, job)}</span> : null}
                            {jobAge ? <span className="mt-cwork-sub-since">{`· ${jobAge}`}</span> : null}
                        </span>
                        {sub?.kind ? (
                            <span className="mt-cwork-sub-tier" data-testid="companion-subagent-tier">
                                {`→ ${sub.kind}`}
                            </span>
                        ) : null}
                    </span>
                </span>
            </li>
        );
    }
    const meta = [
        sub?.kind,
        row.config,
        sub?.background ? t("companion.agents.background") : "",
        age,
    ].filter((s) => !!s);
    return (
        <li className="mt-cwork-end mt-cwork-sub-row" data-testid="companion-subagent" {...endAttrsOf(row, marks)}>
            <span className="mt-cwork-mark">
                <StateMark kind={heatOf(row.state)} />
            </span>
            <span className="mt-cwork-sub-body">
                {heading}
                <span className="mt-cwork-sub-meta truncate" data-tip={row.configTitle || undefined}>
                    <span data-testid="companion-subagent-model">{meta.join(" · ")}</span>
                </span>
            </span>
            <span className="mt-cwork-sub-state" data-state={row.state}>
                {row.stateLabel}
            </span>
        </li>
    );
}

const EndedWords: Partial<Record<CompanionSubagent["state"], { one: string; after: string }>> = {
    done: { one: "companion.agents.finishedOne", after: "companion.agents.finishedIn" },
    stopped: { one: "companion.agents.stoppedOne", after: "companion.agents.stoppedAfter" },
    failed: { one: "companion.agents.failedOne", after: "companion.agents.failedAfter" },
};

// A finished, stopped or failed sub-agent, on one line, when the quiet line is opened: how long it ran, and when it ended.
function FinishedAgent({ sub, now, ticket }: { sub: CompanionSubagent; now: number; ticket: number }) {
    const t = useT();
    const title = shortTask(sub.description ?? "") || sub.kind || t("companion.agents.subagent");
    const words = EndedWords[sub.state] ?? EndedWords.done;
    const ran = sub.started > 0 && sub.ended >= sub.started ? duration(sub.ended - sub.started, "coarse") : "";
    return (
        <li
            className="mt-cwork-sub-row mt-cwork-sub-finished"
            data-testid="companion-subagent-finished"
            data-ended={sub.state}
        >
            <span className="mt-cwork-sub-body">
                <span className="mt-cwork-sub-title truncate" data-tip={sub.description || title}>
                    {ticket > 0 ? <span className="mt-cwork-sub-id">{`#${ticket}`}</span> : null}
                    {title}
                </span>
            </span>
            <span className="mt-cwork-sub-state">
                {[ran ? t(words.after, { time: ran }) : t(words.one), ago(sub.ended, now, "compact")]
                    .filter((s) => !!s)
                    .join(" · ")}
            </span>
        </li>
    );
}

export function AgentsBlockBody({
    rows,
    view,
    marks,
    ended,
    now,
    seeFinished = false,
    onSeeFinished,
    lead,
    placed,
}: {
    rows: AgentRow[];
    view: CompanionView;
    marks: AgentLinkMarks;
    ended: string;
    now: number;
    // The list of the ones that ended is unfolded, and the quiet line's control folds or unfolds it.
    seeFinished?: boolean;
    onSeeFinished?: () => void;
    // The main agent's first name, for the empty line.
    lead?: string;
    // The tickets the Integration panel placed the sub-agents on (placedTickets), shared with the milestone's rows.
    placed?: ReadonlyMap<string, number>;
}) {
    const t = useT();
    const tCount = useTCount();
    const [open, setOpen] = useState(false);
    const subs = new Map((view?.subagents ?? []).map((s) => [s.id, s]));
    const tickets = subagentTickets(view?.subagents, placed);
    const others = rows.filter((r) => !r.main);
    const list = capList(others, open);
    useBlockMore(list.more, open, () => setOpen(!open), "companion-subagents-more");
    const finished = ended ? finishedSubagents(view) : [];
    if (others.length === 0 && !ended) {
        return (
            <EmptyLine loose data-testid="companion-subagents-none">
                {lead ? t("companion.dash.noSubagents", { name: lead }) : t("companion.dash.noSubagentsPlain")}
            </EmptyLine>
        );
    }
    return (
        <div className="mt-cwork-flush" data-bare="">
            {others.length > 0 ? (
                <section className="mt-cwork-section" data-testid="companion-subagents">
                    <ul>
                        {list.shown.map((row) => (
                            <SubAgent
                                key={row.id}
                                row={row}
                                sub={subs.get(row.id)}
                                marks={marks}
                                now={now}
                                ticket={
                                    tickets.get(row.id) ??
                                    subagentTicket(
                                        row.branch ?? "",
                                        subs.get(row.id)?.description ?? "",
                                        undefined,
                                        placed
                                    )
                                }
                            />
                        ))}
                    </ul>
                </section>
            ) : null}
            {ended ? (
                <div className="mt-cwork-slim mt-cwork-slim-start" data-testid="companion-subagents-ended">
                    <span>{ended}</span>
                    {finished.length > 0 ? (
                        <>
                            <span aria-hidden>{" · "}</span>
                            <button
                                type="button"
                                className="mt-cwork-slim-see"
                                aria-expanded={seeFinished}
                                data-testid="companion-subagents-see"
                                onClick={onSeeFinished}
                            >
                                {t(seeFinished ? "companion.agents.hideFinished" : "companion.agents.seeFinished")}
                            </button>
                        </>
                    ) : null}
                </div>
            ) : null}
            {seeFinished && finished.length > 0 ? (
                <ul data-testid="companion-subagents-finished">
                    {finished.map((sub) => (
                        <FinishedAgent
                            key={sub.id}
                            sub={sub}
                            now={now}
                            ticket={tickets.get(sub.id) ?? certainTicket(sub.branch ?? "", sub.description ?? "")}
                        />
                    ))}
                </ul>
            ) : null}
        </div>
    );
}

// The main agent's first name, as the hero shows it (the plan's heading names it).
export function mainName(row: AgentRow): string {
    return (row.first || row.tool || row.name).trim();
}
