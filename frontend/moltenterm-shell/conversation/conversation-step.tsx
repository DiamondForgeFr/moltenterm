// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// What the agent did between two things it said, as steps (FR-CONV-002, #3069, AC-2, AC-9, AC-10, #3220): one line that counts
// them, every step listed with its time and the lines it changed and its detail folded; the detail unfolds to the file it
// read, the diff or the command with its result. The list shows the last steps under a line that counts the ones before them,
// or all of them, and folds whole into the line that counts the steps (#3184). A step in progress carries the loader and its
// time, or what it waits for. The agent's own plan is drawn as the same list, with no detail: its work is in the groups.

import { ChevronDown, ChevronRight, ChevronUp } from "lucide-react";
import { memo, useSyncExternalStore } from "react";
import { TFunction, useT, useTCount } from "../i18n/i18n";
import { useNow } from "../project/use-now";
import { StatusDot } from "../suite/labels";
import { DominoLoader } from "../suite/suite";
import { duration } from "../time-format";
import { useConversationEnv, useFold } from "./conversation-env";
import { allFoldOf, listFoldOf, setFoldIn, stepFoldOf } from "./conversation-folds";
import { askedLines, ConvItem } from "./conversation-model";
import { ToolDetail } from "./conversation-parts";
import {
    Block,
    failuresOf,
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

// Every call in progress waits for the developer: so does the step of the plan they are for, which holds no call itself.
export function callsWait(blocks: Block[]): boolean {
    const doing = blocks.flatMap((block) =>
        block.kind === "work" && block.source === "calls" ? block.steps.filter((step) => step.status === "doing") : []
    );
    return doing.length > 0 && doing.every((step) => waitingOf(step) != null);
}

// The questions the calls asked and what became of them, one line each, under the step where they were asked or under the line
// of a folded group: not behind a fold, so a question and its answer stay in the conversation whoever answered and wherever.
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

// What a step is called: the plan's own words, or what its call does and on what. Never what the agent said, which the
// conversation shows whole (#3220).
export function stepName(step: Step, t: TFunction): { label: string; target: string } {
    const call = step.items[0]?.tool;
    if (call == null) {
        return { label: step.title, target: "" };
    }
    const label = call.family === "other" ? call.name : t(`conversation.tool.${call.family}`);
    return { label, target: call.target ?? "" };
}

function StepTitle({ step }: { step: Step }) {
    const t = useT();
    const { label, target } = stepName(step, t);
    return (
        <span className="mt-conv-step-title">
            {label}
            {target !== "" ? <span className="mt-conv-step-target"> {target}</span> : null}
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
            return failuresOf(step) > 0 ? (
                <StatusDot state="blocked" label={t("conversation.tool.failed")} />
            ) : (
                <Ring done label={t("conversation.step.done")} />
            );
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

// waits: the agent waits for the developer while it is on this step of its plan, whose calls are in a group of their own.
export const StepView = memo(function StepView({
    step,
    blockKey,
    open,
    waits = false,
}: {
    step: Step;
    blockKey: string;
    open: boolean;
    waits?: boolean;
}) {
    const t = useT();
    const { folds } = useConversationEnv();
    const foldKey = stepFoldOf(blockKey, step.key);
    const [shown] = useFold(foldKey, false);
    const expandable = step.items.length > 0;
    const doing = open && step.status === "doing";
    const waiting = doing ? waitingOf(step) : null;
    const held = waiting != null || (doing && waits);
    const time =
        step.status === "doing" ? (
            <LiveTime since={step.start} />
        ) : stepMs(step) > 0 ? (
            <span className="mt-conv-time">{duration(stepMs(step), "precise")}</span>
        ) : null;
    const line = (
        <>
            <span className="mt-conv-step-mark">
                <StepMark step={step} waiting={held} />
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
            data-waiting={held ? "" : undefined}
            data-testid="conversation-step"
        >
            {expandable ? (
                <button
                    type="button"
                    className="mt-conv-step-line"
                    aria-expanded={shown}
                    onClick={() => setFoldIn(folds, blockKey, foldKey, !shown)}
                    data-testid="conversation-step-toggle"
                >
                    {line}
                </button>
            ) : (
                <div className="mt-conv-step-line">{line}</div>
            )}
            <AskedLines items={step.items} />
            {expandable && shown ? (
                <div className="mt-conv-detail" data-testid="conversation-step-detail">
                    {step.items.map((item) => (
                        <ToolDetail key={item.key} item={item} open={open} />
                    ))}
                </div>
            ) : null}
        </li>
    );
});

// What folded steps did, all together. asked: how many questions they asked is said too, for steps whose lines are not shown.
function SumOf({ steps, asked = false }: { steps: Step[]; asked?: boolean }) {
    const tc = useTCount();
    const sum = sumOfSteps(steps);
    return (
        <>
            <LineCounts added={sum.added} removed={sum.removed} />{" "}
            {sum.failures > 0 ? (
                <span className="mt-conv-sum-failures" data-testid="conversation-sum-failures">
                    {tc("conversation.steps.failures", sum.failures)}
                </span>
            ) : null}{" "}
            {asked && sum.questions > 0 ? (
                <span data-testid="conversation-sum-questions">
                    {tc("conversation.steps.questions", sum.questions)}
                </span>
            ) : null}{" "}
            {sum.ms > 0 ? <span className="mt-conv-time">{duration(sum.ms, "precise")}</span> : null}
        </>
    );
}

// The line over the last steps, on the rail (#3184): how many steps come before them and what those did, or the way back to the
// last ones once every step shows.
function BeforeLine({ before, all, onToggle }: { before: Step[]; all: boolean; onToggle: () => void }) {
    const t = useT();
    const tc = useTCount();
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
                        <span className="mt-conv-sum">
                            <SumOf steps={before} asked />{" "}
                            <span className="sr-only">{t("conversation.steps.showAll")}</span>
                            <ChevronRight aria-hidden />
                        </span>
                    </>
                )}
            </button>
        </li>
    );
}

// listed: the steps show until the developer chose.
export const WorkView = memo(function WorkView({
    block,
    open,
    listed: fallback = block.listed,
    waits = false,
}: {
    block: WorkBlock;
    open: boolean;
    listed?: boolean;
    waits?: boolean;
}) {
    const t = useT();
    const tc = useTCount();
    const { folds } = useConversationEnv();
    const [listed, setListed] = useFold(listFoldOf(block.key), fallback);
    const [all] = useFold(allFoldOf(block.key), false);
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
        setFoldIn(folds, block.key, allFoldOf(block.key), !all);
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
                    <span className="mt-conv-work-count">{head}</span>{" "}
                    {listed || block.source === "plan" ? null : (
                        <span className="mt-conv-sum" data-testid="conversation-work-sum">
                            <SumOf steps={block.steps} />
                        </span>
                    )}
                    {listed ? <ChevronDown aria-hidden /> : <ChevronRight aria-hidden />}
                </button>
            </div>
            {listed ? null : <AskedLines items={block.steps.flatMap((step) => step.items)} />}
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
                            <StepView key={step.key} step={step} blockKey={block.key} open={open} waits={waits} />
                        )
                    )}
                </ol>
            ) : null}
        </WorkSection>
    );
});
