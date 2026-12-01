// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// What a workflow view shows of its learning (FR-LRN-002): the mark on an answer prefilled from the developer's earlier
// choices, and a step the developer always skips, folded to one calm row and never removed.

import { History } from "lucide-react";
import { useState } from "react";
import { useT } from "../i18n/i18n";
import { MoltenButton } from "../suite/button";
import { Tag } from "../suite/labels";
import { BlockCount } from "../suite/suite";

// 'd'après vos choix précédents': beside a field the learning filled in. It goes when the developer changes the field.
export function PrefillMark({ className }: { className?: string }) {
    const t = useT();
    return (
        <Tag className={className} data-tip={t("learning.prefill.title")} data-testid="learning-prefill-mark">
            {t("learning.prefill.mark")}
        </Tag>
    );
}

// The same mark on a block's line (#2641): a title already fills most of the line, so the mark is the pill's icon, its
// sentence the tip and the accessible name.
export function PrefillPill() {
    const t = useT();
    return (
        <BlockCount
            data-tip={t("learning.prefill.title")}
            aria-label={t("learning.prefill.mark")}
            data-testid="learning-prefill-mark"
        >
            <History className="size-3.5" aria-hidden />
        </BlockCount>
    );
}

// A step the developer skipped in the last runs in a row. Folded it is one row with a way to open it; opened, or not
// folded, it is the step as it always was. The panel never blocks: nothing here skips the step for the developer.
export function FoldedStep({
    folded,
    title,
    children,
    testId,
}: {
    folded: boolean;
    title: string;
    children: React.ReactNode;
    testId?: string;
}) {
    const t = useT();
    const [open, setOpen] = useState(false);
    if (!folded || open) {
        return <>{children}</>;
    }
    return (
        <div
            className="flex items-center gap-2 rounded-4 border border-dashed border-border px-2.5 py-1.5 text-12 text-muted"
            data-testid={testId ?? "learning-folded-step"}
        >
            <span className="min-w-0 flex-1 truncate text-secondary">{title}</span>
            <span className="shrink-0 text-11">{t("learning.folded.hint")}</span>
            <MoltenButton
                type="button"
                variant="ghost"
                size="sm"
                className="shrink-0 text-12"
                aria-expanded={false}
                onClick={() => setOpen(true)}
            >
                {t("learning.folded.show")}
            </MoltenButton>
        </div>
    );
}
