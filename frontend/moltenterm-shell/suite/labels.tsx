// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The small labels of the DiamondForge suite kit (#2645): the state mark, the rail's count badge, the inline tag and the
// banner, and since #2906 the account tag. Each one is drawn once, here, over labels.css and the --df-state-* slots the
// app maps from its heat scale (the --df-acct-* ones for the account tag), so a later change to a recipe changes every
// surface the same way. Plain React, no app import and no Tailwind class: the folder moves as is into the shared UI kit.
// Text comes from the caller; icons are Lucide components.

import {
    Briefcase,
    Building2,
    CircleAlert,
    FlaskConical,
    GraduationCap,
    Heart,
    House,
    Info,
    Star,
    TriangleAlert,
    User,
} from "lucide-react";
import { accountColorKey, type AccountIconName } from "./account-palette";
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

export const CalloutTones = ["danger", "warning", "info"] as const;

export type CalloutTone = (typeof CalloutTones)[number];

const CalloutIcons: Record<CalloutTone, SuiteIcon> = {
    danger: CircleAlert,
    warning: TriangleAlert,
    info: Info,
};

export type CalloutProps = Omit<React.HTMLAttributes<HTMLDivElement>, "children"> & {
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
    icon?: SuiteIcon;
    children?: React.ReactNode;
};

// A banner that tells something about a place, in a tone: what went wrong (danger), what to watch (warning) or what
// is so (info). It has an icon, a wash of the tone and its border, and it never asks for an action by its colour.
export function Callout({
    tone = "info",
    compact,
    busy,
    busyLabel,
    plain,
    icon,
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
        >
            {busy ? <DominoLoader label={busyLabel} /> : <Icon className="df-callout-icon" aria-hidden />}
            <div className="df-callout-body">{children}</div>
        </div>
    );
}

const AccountIconGlyphs: Record<AccountIconName, SuiteIcon> = {
    briefcase: Briefcase,
    house: House,
    user: User,
    building: Building2,
    flask: FlaskConical,
    graduation: GraduationCap,
    heart: Heart,
    star: Star,
};

export function accountIconGlyph(icon: string | undefined): SuiteIcon | null {
    return (AccountIconGlyphs as Record<string, SuiteIcon>)[icon ?? ""] ?? null;
}

export type AccountTagSize = "sm" | "md";

export type AccountTagProps = Omit<React.HTMLAttributes<HTMLSpanElement>, "children" | "color" | "aria-label"> & {
    // A key of the palette, "1" to "8".
    color: string;
    // 1 to 3 characters, shown as typed; an icon replaces it.
    label: string;
    icon?: string;
    // sm (16 px) in headers, cards, menus and fields; md (20 px) in the rows and the editor of Settings.
    size?: AccountTagSize;
    // The account's name for assistive technologies ("Account: Work"): the colour is never the only signal (WCAG 1.4.1).
    "aria-label": string;
};

// The account tag (FR-ACCT-015): a small key tag, a rounded body with a punched hole on its leading edge, filled with the
// account's colour and holding its label or its icon in the colour's own text. No other mark of the app has that shape:
// the workspace keeps its liseré and its dots, the states keep the heat scale, orange stays the action. It shows once an
// agent has two accounts, wherever that agent's account matters; every surface draws it here and nowhere else
// (build/account-tag.test.ts).
export function AccountTag({ color, label, icon, size = "sm", className, ...rest }: AccountTagProps) {
    const Glyph = accountIconGlyph(icon);
    return (
        <span
            {...rest}
            className={joinClasses("df-acct-tag", className)}
            role="img"
            data-acct={accountColorKey(color)}
            data-size={size === "md" ? "md" : undefined}
        >
            {Glyph ? <Glyph aria-hidden /> : label}
        </span>
    );
}

// The mark of a pane or an agent that is not on the account its workspace names: a triangle in the warning tone, after the
// tag. It is a shape and a tip, so the mismatch never rests on a colour alone; its label says it in words.
export function AccountOffMark({
    className,
    ...rest
}: Omit<React.HTMLAttributes<HTMLSpanElement>, "children" | "aria-label"> & { "aria-label": string }) {
    return (
        <span {...rest} className={joinClasses("df-acct-off", className)} role="img">
            <TriangleAlert aria-hidden />
        </span>
    );
}

export type AccountNamedProps = Omit<React.HTMLAttributes<HTMLSpanElement>, "children" | "color" | "aria-label"> & {
    name: string;
    color: string;
    label: string;
    icon?: string;
    size?: AccountTagSize;
    // The tag's own accessible name ("Account: Work").
    "aria-label": string;
    // The warning mark after the name, with its words.
    off?: { label: string };
};

// The account with its name: the tag, then the name in the secondary text, then the warning mark when the account is not
// the workspace's. A narrow host hides the name (.df-acct-name) and keeps the tag and the mark.
export function AccountNamed({
    name,
    color,
    label,
    icon,
    size,
    "aria-label": ariaLabel,
    off,
    className,
    ...rest
}: AccountNamedProps) {
    return (
        <span {...rest} className={joinClasses("df-acct-named", className)}>
            <AccountTag color={color} label={label} icon={icon} size={size} aria-label={ariaLabel} />
            <span className="df-acct-name">{name}</span>
            {off ? <AccountOffMark aria-label={off.label} /> : null}
        </span>
    );
}

export type AccountSwatchProps = Omit<React.ButtonHTMLAttributes<HTMLButtonElement>, "children" | "color" | "role"> & {
    color: string;
    checked: boolean;
    // Another account of the same agent has this colour: the swatch is dimmed and still allowed.
    used?: boolean;
    "aria-label": string;
};

// One colour of the palette in the editor of an account's identity: a round swatch of the tag's fill, a radio of its group.
export function AccountSwatch({ color, checked, used, className, ...rest }: AccountSwatchProps) {
    return (
        <button
            type="button"
            {...rest}
            className={joinClasses("df-acct-swatch", className)}
            role="radio"
            aria-checked={checked}
            data-acct={accountColorKey(color)}
            data-used={used ? "" : undefined}
        />
    );
}
