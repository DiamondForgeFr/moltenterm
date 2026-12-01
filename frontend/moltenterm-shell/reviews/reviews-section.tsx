// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// A Reviews section (#1061, FR-REV-001 AC12, #2641): the suite's folding SectionBlock, with what only Integration adds to
// it. The label chip is the fold toggle (its test id stays the section's `-toggle` one), the count is the pill's, a folded
// section whose cards work shows the dominoes beside it (#1085, FR-REV-022 AC13), and the section's own actions sit in the
// bar of its line. Every section of the panel shares it, so they read as one list of blocks; nothing here draws a heading,
// a chevron or a list.

import type { SectionBlockProps, SuiteIcon } from "../suite/suite";
import { BlockCount, DominoLoader, SectionBlock } from "../suite/suite";

export type ReviewsSectionProps = Omit<
    SectionBlockProps,
    "title" | "icon" | "count" | "collapsible" | "open" | "onToggle" | "foldProps" | "summary" | "actions"
> & {
    title: string;
    icon: SuiteIcon;
    count?: number | string;
    // What the section holds, in a few words (reviews-summary.ts); none when it has nothing to say.
    summary?: string;
    open: boolean;
    onToggle: () => void;
    // The fold button's test id.
    testId?: string;
    // A folded section whose cards work shows the dominoes by its count: its label names them. An open section leaves it
    // to its cards, so the heading never adds an animation to theirs.
    working?: string;
    // The section's own actions, on its line.
    actions?: React.ReactNode;
};

const stopKeys = (e: React.KeyboardEvent) => e.stopPropagation();

export function ReviewsSection({
    title,
    icon,
    count,
    summary,
    open,
    onToggle,
    testId,
    working,
    actions,
    children,
    ...rest
}: ReviewsSectionProps) {
    const counted = count != null && count !== "";
    const dominoes = !!working && !open;
    return (
        <SectionBlock
            {...rest}
            icon={icon}
            title={title}
            count={
                counted || dominoes ? (
                    <BlockCount>
                        {counted ? count : null}
                        {dominoes ? (
                            <span
                                className="inline-flex shrink-0 text-accent"
                                data-tip={working}
                                data-testid={testId ? `${testId}-working` : undefined}
                            >
                                <DominoLoader label={working} />
                            </span>
                        ) : null}
                    </BlockCount>
                ) : undefined
            }
            summary={summary}
            collapsible
            open={open}
            onToggle={onToggle}
            foldProps={{ "data-testid": testId, onKeyDown: stopKeys }}
            actions={actions}
        >
            {children}
        </SectionBlock>
    );
}
