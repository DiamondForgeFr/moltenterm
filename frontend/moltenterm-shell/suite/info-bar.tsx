// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The suite's info bar (#2646): the strip a page shows above its content to tell the user something and ask for an
// answer (a permission, a warning, a choice), under the page's own bar. The bar is the frame (its room, its line and its
// type); what it says and the answers are the caller's. InfoBarMark is the small tinted tile that tells what kind of
// thing it asks.

import type { HTMLAttributes, ReactNode } from "react";
import { joinClasses } from "./suite";
import "./suite-surfaces.css";

// line: the mark, the words and the answers on one line, wrapping when the bar is narrow. stack: the words, a list and
// the answers one under the other.
export type InfoBarLayout = "line" | "stack";

export type InfoBarProps = HTMLAttributes<HTMLDivElement> & { layout?: InfoBarLayout };

export function InfoBar({ layout = "line", className, children, ...rest }: InfoBarProps) {
    return (
        <div {...rest} className={joinClasses("df-info-bar", className)} data-layout={layout}>
            {children}
        </div>
    );
}

export type InfoBarTone = "accent" | "warning";

export function InfoBarMark({ tone = "accent", children }: { tone?: InfoBarTone; children?: ReactNode }) {
    return (
        <span className="df-info-bar-mark" data-tone={tone}>
            {children}
        </span>
    );
}
