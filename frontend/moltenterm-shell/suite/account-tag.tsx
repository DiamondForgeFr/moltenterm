// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The account tag of the DiamondForge suite kit (FR-ACCT-015, #2906): the key tag, the mark of an account that is not the
// workspace's, the account with its name and the colour swatch of the editor. Drawn once, here, over labels.css and the
// --df-acct-* slots the app maps from its palette tokens, like the small labels of labels.tsx, and kept in a file of its own:
// the tag shows only while an agent has two accounts, so the startup JavaScript must not carry it (the surfaces that show it
// reach it through settings/agent-accounts-lazy.tsx, and build/entry-guard.ts fails the renderer build if the entry imports
// it again). Plain React, no app import and no Tailwind class. Text comes from the caller; icons are Lucide components.

import {
    Briefcase,
    Building2,
    FlaskConical,
    GraduationCap,
    Heart,
    House,
    Star,
    TriangleAlert,
    User,
} from "lucide-react";
import { accountColorKey, type AccountIconName } from "./account-palette";
import "./labels.css";
import { joinClasses, type SuiteIcon } from "./suite";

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
