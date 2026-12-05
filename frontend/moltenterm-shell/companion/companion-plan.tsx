// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The plan of the main agent, "Plan of <first name>" (#2430), in the Agents block under the agent and its sub-agents:
// the steps the agent published with `molten agent plan`, or its native task list. It is the suite's step timeline
// (suite/step-timeline.tsx, #2694) with the companion's words, its working mark and the chip of the agent that works on a
// step: a progress bar, then the steps on a vertical rail, done (a check, its time), the current step ("in progress ·
// N min") and to do (a hollow dot). Display only.

import { getLocale, useT, useTCount } from "../i18n/i18n";
import type { StateMarkKind } from "../state-mark";
import { stepMark } from "../step-mark";
import { StepTimeline, type TimelineStep } from "../suite/step-timeline";
import { ago, duration, when } from "../time-format";
import { heatOf, LinkAgent, todoEnd } from "./companion-milestone-model";
import type { CompanionTodo } from "./companion-model";
import { endAttrs, EndMarks, LinkChip } from "./companion-tasks";

// The state each step's link end takes when no agent works on it: a step's own state.
const StepHeat: Record<string, StateMarkKind> = { completed: "ready", in_progress: "running", pending: "draft" };

const NoMarks: EndMarks = { chips: false, lit: new Set(), ends: new Set() };

export function PlanSection({
    todos,
    name,
    updatedAt,
    now,
    links,
    marks,
}: {
    todos: CompanionTodo[];
    name: string;
    updatedAt?: number;
    now: number;
    // The agent each step works with (its link to the agent drawn by the work area), by step index.
    links?: ReadonlyMap<number, LinkAgent>;
    marks?: EndMarks;
}) {
    const t = useT();
    const tc = useTCount();
    if (todos == null || todos.length === 0) {
        return null;
    }
    const locale = getLocale();
    const linkMarks = marks ?? NoMarks;
    const current = todos.find((todo) => todo.status === "in_progress");
    const updated = updatedAt ? t("companion.plan.updated", { time: ago(updatedAt, now, "compact") }) : "";
    const time = current
        ? current.at > 0
            ? t("companion.plan.inProgressFor", { duration: duration(now - current.at, "coarse") })
            : t("companion.plan.inProgress")
        : updated;
    const steps = todos.map((todo, index): TimelineStep => {
        const at = todo.at ?? 0;
        const agent = links?.get(index);
        const heat = agent != null ? heatOf(agent.state) : (StepHeat[todo.status] ?? "draft");
        const meta =
            todo.status === "completed" && at > 0
                ? when(at, "clock", { locale })
                : todo.status === "in_progress" && at > 0
                  ? // The plan's head already says "in progress": the step gives its duration only (#2441).
                    duration(now - at, "coarse")
                  : "";
        return {
            text: todo.text,
            status: todo.status,
            meta,
            trail: linkMarks.chips && agent != null ? <LinkChip agent={agent} /> : null,
            attrs: endAttrs(todoEnd(index), heat, linkMarks),
        };
    });
    return (
        <StepTimeline
            className="mt-cdash-plan"
            data-section="plan"
            data-testid="companion-plan"
            title={t("companion.plan.word")}
            label={t("companion.plan.title", { name })}
            steps={steps}
            time={time}
            timeQuiet={!current}
            timeTip={updated || undefined}
            words={{
                done: t("companion.plan.done"),
                current: t("companion.plan.current"),
                todo: t("companion.plan.todo"),
                folded: (count) => tc("companion.plan.folded", count, { count }),
                head: (title, done, total) => t("suite.stepTimeline.head", { title, done, total }),
            }}
            mark={stepMark}
            testIds={{ time: "companion-plan-updated", fold: "companion-plan-folded", step: "companion-plan-step" }}
        />
    );
}
