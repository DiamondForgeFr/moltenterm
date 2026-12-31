// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// What the agent did between the developer's message and its answer, as steps (FR-CONV-002, #3069, AC-2, AC-9, AC-10): one
// line of progress, every step listed with its time and the lines it changed and its detail folded; the detail unfolds to
// what the agent said, the files it read, the diffs and the commands with their results. The list shows the last steps under a
// line that counts the ones before them, or all of them, and folds whole into one line that counts the steps (#3184). A step
// in progress carries the loader and its time, or what it waits for.

import { ChevronDown, ChevronRight, ChevronUp } from "lucide-react";
import { memo, useMemo, useSyncExternalStore } from "react";
import { useT, useTCount } from "../i18n/i18n";
import { useNow } from "../project/use-now";
import { StatusDot } from "../suite/labels";
import { DominoLoader } from "../suite/suite";
import { duration } from "../time-format";
import { useConversationEnv, useFold } from "./conversation-env";
import { allFoldOf, listFoldOf, stepFoldOf } from "./conversation-folds";
import { askedLines, ConvItem } from "./conversation-model";
import { AgentText, ToolDetail } from "./conversation-parts";
import {
    detailOf,
    LastShown,
    splitToCome,
    Step,
    stepMs,
    stepsBefore,
    sumOfSteps,
    WorkBlock,
} from "./conversation-steps";
import { WorkSection } from "./conversation-steps-hold";

// How long a step in progress has gone, ticking while the view shows.
export function LiveTime({ since }: { since?: number }) {
    const now = useNow(since != null);
    if (since == null) {
        return null;
    }
    return <span className="mt-conv-time">{duration(Math.max(0, now - since), "precise")}</span>;
}

function LineCounts({ added, removed }: { added: number; removed: number }) {
    if (added <= 0 && removed <= 0) {
        return null;
    }
    return (
        <span className="mt-conv-tool-diff" data-testid="conversation-step-lines">
            {added > 0 ? <span className="mt-conv-tool-added">+{added}</span> : null}
            {removed > 0 ? <span className="mt-conv-tool-removed">−{removed}</span> : null}
        </span>
    );
}

// What a step in progress waits for, as its own last call says: the developer's permission or their answer.
export function waitingOf(step: Step): "permission" | "answer" | null {
    const last = step.items[step.items.length - 1];
    if (last?.kind !== "tool" || last.tool == null || last.tool.done || last.tool.error) {
        return null;
    }
    if (last.tool.family === "question") {
        return "answer";
    }
    return last.tool.approval ? "permission" : null;
}

// The questions the step's calls asked and what became of them, one line each, in the step where they were asked: not behind
// the step's fold, so a question and its answer stay in the conversation whoever answered and wherever.
function AskedLines({ items }: { items: ConvItem[] }) {
    const t = useT();
    const calls = items.flatMap((item) => {
        const lines = item.kind === "tool" ? askedLines(item.tool) : null;
        return lines == null ? [] : [{ key: item.key, lines }];
    });
    if (calls.length === 0) {
        return null;
    }
    return (
        <ul className="mt-conv-asked" aria-label={t("conversation.asked.list")} data-testid="conversation-asked">
            {calls.flatMap((call) =>
                call.lines.map((line, i) => (
                    <li key={`${call.key}:${i}`} className="mt-conv-asked-line" data-testid="conversation-asked-line">
                        <span className="mt-conv-asked-q">{line.question}</span>{" "}
                        {line.notAnswered ? (
                            <span className="mt-conv-asked-none" data-testid="conversation-asked-none">
                                {t("conversation.asked.none")}
                            </span>
                        ) : line.answer !== "" ? (
                            <strong className="mt-conv-asked-a" data-testid="conversation-asked-answer">
                                {line.answer}
                            </strong>
                        ) : null}
                    </li>
                ))
            )}
        </ul>
    );
}

function StepTitle({ step }: { step: Step }) {
    const t = useT();
    if (step.title !== "") {
        return <span className="mt-conv-step-title">{step.title}</span>;
    }
    const call = step.titleTool?.tool;
    if (call == null) {
        return <span className="mt-conv-step-title" />;
    }
    const label = call.family === "other" ? call.name : t(`conversation.tool.${call.family}`);
    return (
        <span className="mt-conv-step-title">
            {label}
            {call.target ? <span className="mt-conv-step-target"> {call.target}</span> : null}
        </span>
    );
}

// A ring on the rail: green once the step is done, grey while it is to come or was left.
function Ring({ done, label }: { done: boolean; label: string }) {
    return <span className="mt-conv-ring" data-done={done ? "" : undefined} role="img" aria-label={label} />;
}

function StepMark({ step, waiting }: { step: Step; waiting: boolean }) {
    const t = useT();
    switch (step.status) {
        case "done":
            return <Ring done label={t("conversation.step.done")} />;
        case "doing":
            return waiting ? (
                <StatusDot state="waiting" label={t("conversation.step.waiting")} />
            ) : (
                <DominoLoader className="mt-dominos-icon" label={t("conversation.step.doing")} />
            );
        case "stopped":
            return <StatusDot state="blocked" label={t("conversation.step.stopped")} />;
        case "left":
            return <Ring done={false} label={t("conversation.step.left")} />;
        default:
            return <Ring done={false} label={t("conversation.step.todo")} />;
    }
}

function StepDetail({ items, open }: { items: ConvItem[]; open: boolean }) {
    return (
        <div className="mt-conv-detail" data-testid="conversation-step-detail">
            {items.map((item) =>
                item.kind === "text" ? (
                    <AgentText key={item.key} item={item} />
                ) : (
                    <ToolDetail key={item.key} item={item} open={open} />
                )
            )}
        </div>
    );
}

export const StepView = memo(function StepView({
    step,
    blockKey,
    open,
}: {
    step: Step;
    blockKey: string;
    open: boolean;
}) {
    const t = useT();
    const [shown, setShown] = useFold(stepFoldOf(blockKey, step.key), false);
    const detail = useMemo(() => detailOf(step), [step]);
    const expandable = detail.length > 0;
    const waiting = open && step.status === "doing" ? waitingOf(step) : null;
    const time =
        step.status === "doing" ? (
            <LiveTime since={step.start} />
        ) : stepMs(step) > 0 ? (
            <span className="mt-conv-time">{duration(stepMs(step), "precise")}</span>
        ) : null;
    const line = (
        <>
            <span className="mt-conv-step-mark">
                <StepMark step={step} waiting={waiting != null} />
            </span>
            <StepTitle step={step} />
            {waiting != null ? (
                <span className="mt-conv-waiting" data-testid="conversation-step-waiting">
                    {t(
                        waiting === "permission"
                            ? "conversation.step.waitingPermission"
                            : "conversation.step.waitingAnswer"
                    )}
                </span>
            ) : null}
            <span className="mt-conv-step-meta">
                <LineCounts added={step.added} removed={step.removed} />
                {time}
                {expandable ? shown ? <ChevronDown aria-hidden /> : <ChevronRight aria-hidden /> : null}
            </span>
        </>
    );
    return (
        <li
            className="mt-conv-step"
            data-status={step.status}
            data-waiting={waiting != null ? "" : undefined}
            data-testid="conversation-step"
        >
            {expandable ? (
                <button
                    type="button"
                    className="mt-conv-step-line"
                    aria-expanded={shown}
                    onClick={() => setShown(!shown)}
                    data-testid="conversation-step-toggle"
                >
                    {line}
                </button>
            ) : (
                <div className="mt-conv-step-line">{line}</div>
            )}
            <AskedLines items={step.items} />
            {expandable && shown ? <StepDetail items={detail} open={open} /> : null}
        </li>
    );
});

// The line over the last steps, on the rail (#3184): how many steps come before them and what those did, or the way back to the
// last ones once every step shows.
function BeforeLine({ before, all, onToggle }: { before: Step[]; all: boolean; onToggle: () => void }) {
    const t = useT();
    const tc = useTCount();
    const sum = sumOfSteps(before);
    return (
        <li className="mt-conv-step mt-conv-before">
            <button
                type="button"
                className="mt-conv-step-line"
                aria-expanded={all}
                onClick={onToggle}
                data-testid="conversation-before-toggle"
            >
                <span className="mt-conv-step-mark" aria-hidden>
                    <span className="mt-conv-dots">
                        <i />
                        <i />
                        <i />
                    </span>
                </span>
                {all ? (
                    <>
                        <span className="mt-conv-before-count">
                            {t("conversation.steps.lastOnly", { count: LastShown })}
                        </span>
                        <ChevronUp aria-hidden />
                    </>
                ) : (
                    <>
                        <span className="mt-conv-before-count">{tc("conversation.steps.before", before.length)}</span>{" "}
                        <span className="mt-conv-step-meta">
                            <LineCounts added={sum.added} removed={sum.removed} />{" "}
                            {sum.failures > 0 ? (
                                <span className="mt-conv-before-failures" data-testid="conversation-before-failures">
                                    {tc("conversation.steps.failures", sum.failures)}
                                </span>
                            ) : null}{" "}
                            {sum.questions > 0 ? (
                                <span data-testid="conversation-before-questions">
                                    {tc("conversation.steps.questions", sum.questions)}
                                </span>
                            ) : null}{" "}
                            {sum.ms > 0 ? (
                                <span className="mt-conv-time">{duration(sum.ms, "precise")}</span>
                            ) : null}{" "}
                            <span className="sr-only">{t("conversation.steps.showAll")}</span>
                            <ChevronRight aria-hidden />
                        </span>
                    </>
                )}
            </button>
        </li>
    );
}

export const WorkView = memo(function WorkView({ block, open }: { block: WorkBlock; open: boolean }) {
    const t = useT();
    const tc = useTCount();
    const { folds } = useConversationEnv();
    const [listed, setListed] = useFold(listFoldOf(block.key), true);
    const [all, setAll] = useFold(allFoldOf(block.key), false);
    const [comeShown, setComeShown] = useFold(`${block.key}:come`, false);
    const unfolded = (step: Step) => folds.get(stepFoldOf(block.key, step.key)) === true;
    // Read from the store as a count, so that a step that unfolds draws the list again only when it changes what is listed.
    const countBefore = () => stepsBefore(block.steps, unfolded).length;
    useSyncExternalStore(folds.subscribe, countBefore, countBefore);
    const before = stepsBefore(block.steps, all ? () => false : unfolded);
    const hidden = new Set(all ? [] : before);
    // Going back to the last steps folds the details of the ones it puts away: an unfolded one would stay, with all after it.
    const toggleAll = () => {
        if (all) {
            before.filter(unfolded).forEach((step) => folds.set(stepFoldOf(block.key, step.key), false));
        }
        setAll(!all);
    };
    const { folded } = splitToCome(block.steps);
    const first = folded[0];
    const head =
        block.total !== undefined
            ? tc("conversation.steps.plan", block.done, { total: block.total })
            : tc("conversation.steps.count", block.steps.length);
    return (
        <WorkSection source={block.source}>
            <div className="mt-conv-work-head">
                <button
                    type="button"
                    className="mt-conv-work-toggle"
                    aria-expanded={listed}
                    onClick={() => setListed(!listed)}
                    data-testid="conversation-work-toggle"
                >
                    <span className="mt-conv-work-count">{head}</span>
                    {listed ? <ChevronDown aria-hidden /> : <ChevronRight aria-hidden />}
                </button>
            </div>
            {listed ? (
                <ol className="mt-conv-steps" aria-label={t("conversation.steps.list")}>
                    {before.length > 0 ? (
                        <BeforeLine key=":before" before={before} all={all} onToggle={toggleAll} />
                    ) : null}
                    {block.steps.map((step) =>
                        step === first ? (
                            <li key={`${step.key}:come`} className="mt-conv-come">
                                <button
                                    type="button"
                                    className="mt-conv-work-toggle"
                                    aria-expanded={comeShown}
                                    onClick={() => setComeShown(!comeShown)}
                                    data-testid="conversation-come-toggle"
                                >
                                    <span className="mt-conv-work-count">
                                        {tc("conversation.steps.more", folded.length)}
                                    </span>
                                    {comeShown ? <ChevronDown aria-hidden /> : <ChevronRight aria-hidden />}
                                </button>
                                {comeShown ? (
                                    <ol className="mt-conv-steps" aria-label={t("conversation.steps.list")}>
                                        {folded.map((late) => (
                                            <StepView key={late.key} step={late} blockKey={block.key} open={open} />
                                        ))}
                                    </ol>
                                ) : null}
                            </li>
                        ) : folded.includes(step) || hidden.has(step) ? null : (
                            <StepView key={step.key} step={step} blockKey={block.key} open={open} />
                        )
                    )}
                </ol>
            ) : null}
        </WorkSection>
    );
});
