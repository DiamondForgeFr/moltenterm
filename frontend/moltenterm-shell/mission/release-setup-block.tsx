// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// A block of the release setup (#2641): the suite's SectionBlock for a titled group of choices, with the learning's mark
// (FR-LRN-004) in the pill of its line when the field holds the value learned from earlier runs, and its choices in the
// panel's own rhythm. Every block of the setup's screens is drawn from here, so none of them draws a card or a title of
// its own.

import { PrefillPill } from "../learning/prefill-mark";
import { joinClasses, SectionBlock, type SectionBlockProps } from "../suite/suite";
import { suiteIcon, type SuiteIconName } from "../suite/suite-icons";

export type SetupBlockProps = Omit<SectionBlockProps, "title" | "icon" | "count" | "tabs" | "actions" | "footer"> & {
    title: string;
    concept: SuiteIconName;
    // The choices of the block still hold a value learned from the developer's earlier runs.
    learned?: boolean;
};

export function SetupBlock({ title, concept, learned, children, className, ...rest }: SetupBlockProps) {
    return (
        <SectionBlock
            {...rest}
            icon={suiteIcon(concept)}
            title={title}
            count={learned ? <PrefillPill /> : undefined}
            className={joinClasses("min-w-0", className)}
        >
            <div className="flex min-w-0 flex-col gap-2">{children}</div>
        </SectionBlock>
    );
}
