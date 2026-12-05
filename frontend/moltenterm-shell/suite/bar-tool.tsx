// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// A tool of a block's bar (#2694, moved from the companion's BlockTool): the suite's bar button with its accessible name,
// its tip and its states. It serves the agent's toolbar in the companion and the action bar of the CI/CD pipeline alike.
// Plain React over suite.css, no app import: text comes from the caller.

import type { ComponentPropsWithRef, ReactNode } from "react";
import { BlockBarButton, joinClasses, type SuiteIcon } from "./suite";

export type BarToolProps = Omit<ComponentPropsWithRef<"button">, "aria-label" | "children" | "onClick" | "ref"> & {
    // The tool's name for assistive technology, and its tip unless `tip` says more.
    label: string;
    onClick?: (e: React.MouseEvent<HTMLButtonElement>) => void;
    pressed?: boolean;
    // The tool opens a dialog: it says so, and whether it is open.
    opens?: { open: boolean };
    // The tool folds and unfolds what its block shows, with no dialog: whether that is unfolded.
    expanded?: boolean;
    // What the tool does is under way.
    busy?: boolean;
    // A popover that says more than the name.
    tip?: string;
    testId?: string;
    buttonRef?: React.Ref<HTMLButtonElement>;
    // A tool of icon and words: the icon, a short label the bar gives up when its line is short (fit-bar.ts), and the
    // tool's state mark after them, which stays. A tool of a free glyph or text passes children instead.
    icon?: SuiteIcon;
    text?: string;
    mark?: ReactNode;
    children?: ReactNode;
};

export function BarTool({
    label,
    onClick,
    pressed,
    opens,
    expanded,
    busy,
    tip,
    testId,
    buttonRef,
    icon: Icon,
    text,
    mark,
    children,
    className,
    ...rest
}: BarToolProps) {
    return (
        <BlockBarButton
            {...rest}
            ref={buttonRef}
            className={className}
            aria-label={label}
            data-tip={tip ?? label}
            aria-pressed={opens == null ? pressed : undefined}
            aria-haspopup={opens != null ? "dialog" : undefined}
            aria-expanded={opens != null ? opens.open : expanded}
            aria-busy={busy || undefined}
            onClick={(e) => {
                e.stopPropagation();
                onClick?.(e);
            }}
            data-testid={testId}
        >
            {Icon ? <Icon className="df-bar-icon" aria-hidden /> : null}
            {text ? <span data-bar-label="">{text}</span> : null}
            {mark ? <span className="df-bar-mark">{mark}</span> : null}
            {children}
        </BlockBarButton>
    );
}

// A group mark of a bar: the icon of where the tools after it act (this computer, GitHub). The bar gives it up first when
// its line is short, by hiding it visually (suite.css): it is still in the page, so assistive technology reads where the
// tools after it act whatever the width.
export function BarPlace({ icon: Icon, label, className }: { icon: SuiteIcon; label: string; className?: string }) {
    return (
        <span
            className={joinClasses("df-bar-place", className)}
            data-bar-place=""
            role="img"
            aria-label={label}
            data-tip={label}
        >
            <Icon className="df-bar-icon" aria-hidden />
        </span>
    );
}
