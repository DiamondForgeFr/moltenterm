// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The one Pill of MoltenTerm's headers (FR-SHELL-052, DS-SHELL-093): 20 px high, radius 6, 11/500, tones neutral,
// warning, waiting (an agent waits on you, FR-SHELL-116) and danger, an optional 6 px dot shaped by its tone's state
// and an optional trailing action. It replaces the header's label styles (agent label, tree chip, offers, the durable
// shield). The header is the panel's drag handle: the pill's buttons
// keep the pointer to themselves.

import { cn, makeIconClass } from "@/util/util";
import type { MouseEvent } from "react";
import { DominoLoader } from "../suite/suite";
import type { PillTone } from "./header-model";
import "./header.css";

export type PillProps = {
    label: string;
    // What a narrow header says instead (agent-bar.css); the tip still says the whole.
    short?: string;
    tone?: PillTone;
    title?: string;
    dot?: boolean;
    icon?: string;
    // Something loads or works: the inline dominoes take the icon's place (DS-SHELL-154).
    busy?: boolean;
    // The whole pill as a button (open the session options, stop multi input).
    onClick?: () => void;
    // A trailing action ("Go"), its own button.
    action?: string;
    actionLabel?: string;
    onAction?: () => void;
    className?: string;
    testId?: string;
};

function stop(e: MouseEvent) {
    e.stopPropagation();
}

export function Pill({
    label,
    short,
    tone = "neutral",
    title,
    dot,
    icon,
    busy,
    onClick,
    action,
    actionLabel,
    onAction,
    className,
    testId,
}: PillProps) {
    const classes = cn("molten-pill", tone !== "neutral" && `is-${tone}`, className);
    const body = (
        <>
            {dot ? <span className="molten-pill-dot" aria-hidden /> : null}
            {busy ? <DominoLoader /> : null}
            {icon && !busy ? <i className={cn(makeIconClass(icon, false), "molten-pill-icon")} aria-hidden /> : null}
            <span className="molten-pill-label">{label}</span>
            {short ? <span className="molten-pill-short">{short}</span> : null}
        </>
    );
    if (onClick != null && action == null) {
        return (
            <button
                type="button"
                className={classes}
                data-tip={title}
                onMouseDown={stop}
                onClick={(e) => {
                    e.stopPropagation();
                    onClick();
                }}
                data-testid={testId}
                data-tone={tone}
                data-short={short ? "" : undefined}
            >
                {body}
            </button>
        );
    }
    return (
        <span
            className={classes}
            data-tip={title}
            data-testid={testId}
            data-tone={tone}
            data-short={short ? "" : undefined}
            role={tone === "neutral" ? undefined : "status"}
        >
            {body}
            {action ? (
                <button
                    type="button"
                    className="molten-pill-action"
                    aria-label={actionLabel ?? action}
                    data-tip={actionLabel ?? action}
                    onMouseDown={stop}
                    onClick={(e) => {
                        e.stopPropagation();
                        onAction?.();
                    }}
                >
                    {action}
                </button>
            ) : null}
        </span>
    );
}
