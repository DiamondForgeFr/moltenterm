// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The Validate window's three nodes (FR-REV-038 AC1): Explanation, Merge, Cleanup. A node that is reached or reachable
// leads to its step; the one the window is at is marked as the current step for assistive technology, and every node says
// its state in words, never by its colour alone.

import { cn } from "@/util/util";
import { BookOpen, Brush, Check, GitMerge, TriangleAlert, X } from "lucide-react";
import { useT } from "../i18n/i18n";
import { DominoLoader } from "../suite/suite";
import { lineFill, NodeTone, NodeView, WindowStepId } from "./review-validate-flow";
import "./review-validate.css";

const StepIcons = { explain: BookOpen, merge: GitMerge, cleanup: Brush } as const;

const NodeTones: Record<NodeTone | "current", string> = {
    todo: "border-line-strong text-muted",
    running: "border-accent/70 bg-accent/15 text-accent",
    current: "border-accent/70 bg-accent/15 text-accent ring-4 ring-accent/10",
    done: "border-success/55 bg-success/12 text-success",
    warn: "border-warning/60 bg-warning/12 text-warning",
    bad: "border-danger/60 bg-danger/12 text-danger",
};

function NodeMark({ id, tone }: { id: WindowStepId; tone: NodeTone }) {
    if (tone === "done") {
        return <Check className="h-3.5 w-3.5" aria-hidden />;
    }
    if (tone === "bad") {
        return <X className="h-3.5 w-3.5" aria-hidden />;
    }
    if (tone === "warn") {
        return <TriangleAlert className="h-3.5 w-3.5" aria-hidden />;
    }
    if (tone === "running") {
        return <DominoLoader className="mt-dominos-node" />;
    }
    const Icon = StepIcons[id];
    return <Icon className="h-3.5 w-3.5" aria-hidden />;
}

function NodeBody({ node }: { node: NodeView }) {
    // The step the window is at keeps the action colour while it only waits; a problem or a done mark shows its own.
    const tone = node.current && node.tone === "todo" ? "current" : node.tone;
    return (
        <>
            <span
                className={cn(
                    "mt-vnode grid h-8 w-8 place-items-center rounded-full border bg-surface-3",
                    NodeTones[tone]
                )}
                data-tone={node.tone}
                aria-hidden
            >
                <NodeMark id={node.id} tone={node.tone} />
            </span>
            <span className={cn("text-12 leading-4", node.current ? "font-semibold text-primary" : "text-muted")}>
                {node.label}
            </span>
            <span className="sr-only">{node.stateText}</span>
        </>
    );
}

export function WindowStepper({ nodes, active, onGo }: { nodes: NodeView[]; active: WindowStepId; onGo: (id: WindowStepId) => void }) {
    const t = useT();
    const fill = lineFill(active);
    return (
        <ol
            className="mt-3.5 flex list-none p-0 pb-1"
            aria-label={t("review.validate.stepsLabel")}
            data-testid="validate-stepper"
        >
            {nodes.map((node, i) => (
                <li
                    key={node.id}
                    className="mt-vstep"
                    data-reached={i > 0 ? String(fill[i - 1]) : undefined}
                    data-testid={`validate-node-${node.id}`}
                    data-tone={node.tone}
                    aria-current={node.current ? "step" : undefined}
                >
                    {node.enabled ? (
                        <button
                            type="button"
                            className="flex w-full cursor-pointer flex-col items-center gap-1.5 rounded-4 p-0 text-center"
                            onClick={() => onGo(node.id)}
                            data-testid={`validate-go-${node.id}`}
                        >
                            <NodeBody node={node} />
                        </button>
                    ) : (
                        <div className="flex w-full flex-col items-center gap-1.5 text-center">
                            <NodeBody node={node} />
                        </div>
                    )}
                </li>
            ))}
        </ol>
    );
}
