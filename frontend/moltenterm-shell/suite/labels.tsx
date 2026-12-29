// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The small labels of the DiamondForge suite kit (#2645): the state mark, the rail's count badge, the inline tag and the
// banner. Each one is drawn once, here, over labels.css and the --df-state-* slots the app maps from its heat scale, so a
// later change to a recipe changes every surface the same way. Plain React, no app import and no Tailwind class: the
// folder moves as is into the shared UI kit. Text comes from the caller; icons are Lucide components.

import { CircleAlert, CircleCheck, Info, TriangleAlert } from "lucide-react";
import "./labels.css";
import { DominoLoader, joinClasses, type SuiteIcon } from "./suite";

// One state of the heat scale, which has one shape and one colour: a diamond when blocked, a turning arc when running,
// a filled dot when ready, a hollow dot for a draft or what is off, a haloed dot when it waits on someone.
export const StatusDotStates = ["blocked", "running", "ready", "draft", "waiting"] as const;

export type StatusDotState = (typeof StatusDotStates)[number];

// The state mark (FR-SHELL-116): the state's shape in its heat colour, so a state never rests on its colour alone
// (WCAG 1.4.1). It is 8 px at least, since the arc and the diamond stop reading below. label is the state's accessible
// name when no text next to the mark says it; without it the mark is hidden from assistive technologies. Straw
// (warning) is never a dot: it is a Tag or a Callout, with words. The running arc stands still here; an app that wants it
// to turn puts its own clock on it (MoltenTerm's StateMark does).
export function StatusDot({
    state,
    label,
    className,
    ...rest
}: Omit<React.HTMLAttributes<HTMLSpanElement>, "children"> & { state: StatusDotState; label?: string }) {
    return (
        <span
            {...rest}
            className={joinClasses("df-status-dot", className)}
            role={label ? "img" : undefined}
            aria-label={label || undefined}
            aria-hidden={label ? undefined : true}
            data-state={state}
        />
    );
}

// The count on an icon's corner, in a state's colour (a rail button's badge): a number, or a bare dot when the count
// would not fit. It is positioned absolutely over a positioned host and cut out of it by a ring of the host's colour; the
// caller places it on a corner. A count of 0 is not drawn by the caller. `inline` is the same fill and figure beside a
// title, in the flow: no position and no cut-out ring (a card's count by state, #2948).
export function CountBadge({
    state,
    dot,
    inline,
    className,
    children,
    ...rest
}: React.HTMLAttributes<HTMLSpanElement> & { state: StatusDotState; dot?: boolean; inline?: boolean }) {
    return (
        <span
            {...rest}
            className={joinClasses("df-count-badge", className)}
            data-state={state}
            data-dot={dot ? "" : undefined}
            data-inline={inline ? "" : undefined}
        >
            {dot ? null : children}
        </span>
    );
}

export const TagTones = ["neutral", "accent", "success", "warning", "danger", "running", "sunk"] as const;

export type TagTone = (typeof TagTones)[number];

// The edge: solid by default, dashed for a label that says "not quite" (a page that is discreet, not private, #2727).
export const TagPatterns = ["solid", "dashed"] as const;

export type TagPattern = (typeof TagPatterns)[number];

// A short word or two about what stands next to it: a kind, a status, a version's channel. Neutral by default; success,
// warning and danger take their state's colour; accent is the action's orange and is only for what is an action's
// outcome, never for a plain status (orange marks actions, #1319); running is what goes on now (the header's CI verdict
// while the CI runs): the heat scale's running colour on the edge and the wash, the word in the secondary text, and a
// DominoLoader inside takes the heat; sunk is a neutral label pressed into the surface, in the theme's sink, for what is
// set apart (a private page). A tag has one shape: 18 px, the control radius, 11 px.
export function Tag({
    tone = "neutral",
    pattern = "solid",
    icon: Icon,
    className,
    children,
    ...rest
}: React.HTMLAttributes<HTMLSpanElement> & { tone?: TagTone; pattern?: TagPattern; icon?: SuiteIcon }) {
    return (
        <span
            {...rest}
            className={joinClasses("df-tag", className)}
            data-tone={tone}
            data-pattern={pattern === "solid" ? undefined : pattern}
        >
            {Icon ? <Icon aria-hidden /> : null}
            {children}
        </span>
    );
}

export const CalloutTones = ["danger", "warning", "info", "success"] as const;

export type CalloutTone = (typeof CalloutTones)[number];

const CalloutIcons: Record<CalloutTone, SuiteIcon> = {
    danger: CircleAlert,
    warning: TriangleAlert,
    info: Info,
    success: CircleCheck,
};

// The line along a callout's bottom edge that tells it leaves by itself: it shrinks from `from` (1 is the full width) to 0
// over `ms`. The caller owns the clock and changes `id` whenever the countdown restarts or changes, which draws the line
// anew from `from`; `held` is the line standing still at `from`, dimmed, while the countdown waits. The kit does no timing.
export type CalloutDrain = { id: string | number; from: number; ms: number; held?: boolean };

export type CalloutProps = Omit<React.ComponentPropsWithRef<"div">, "children"> & {
    tone?: CalloutTone;
    // A line in a panel's margin or a sheet: smaller padding and type.
    compact?: boolean;
    // The callout says what loads or runs: the inline dominoes stand in for the icon (waiting = domino).
    busy?: boolean;
    // Names what works for assistive technologies, when the message next to the dominoes does not say it.
    busyLabel?: string;
    // A longer message (a list, a paragraph, buttons): the text keeps the secondary text colour, and only the border,
    // the wash and the icon carry the tone. A short message takes the tone's colour.
    plain?: boolean;
    // A flat row with the tone's rail, for a dialog's body, whose frame is the dialog's: the form a block, a popover and
    // a confirm give it by themselves.
    flat?: boolean;
    icon?: SuiteIcon;
    // A message that leaves by itself: the line that runs down along its bottom edge.
    drain?: CalloutDrain;
    children?: React.ReactNode;
};

// A banner that tells something about a place, in a tone: what went wrong (danger), what to watch (warning), what is
// so (info) or what went through (success). It has an icon, a wash of the tone and its border, and it never asks for an
// action by its colour.
export function Callout({
    tone = "info",
    compact,
    busy,
    busyLabel,
    plain,
    flat,
    icon,
    drain,
    className,
    children,
    ...rest
}: CalloutProps) {
    const Icon = icon ?? CalloutIcons[tone];
    return (
        <div
            {...rest}
            className={joinClasses("df-callout", className)}
            data-tone={tone}
            data-compact={compact ? "" : undefined}
            data-plain={plain ? "" : undefined}
            data-flat={flat ? "" : undefined}
            data-drain={drain ? "" : undefined}
        >
            {busy ? <DominoLoader label={busyLabel} /> : <Icon className="df-callout-icon" aria-hidden />}
            <div className="df-callout-body">{children}</div>
            {drain ? (
                <span
                    key={drain.id}
                    className="df-callout-drain"
                    data-held={drain.held ? "" : undefined}
                    style={{ "--df-drain-from": drain.from, "--df-drain-ms": `${drain.ms}ms` } as React.CSSProperties}
                    aria-hidden
                />
            ) : null}
        </div>
    );
}
