// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// What the RC ships (FR-REL-010 AC-4): the entry the RC's row opens. The list of what a station ships, ticket by ticket
// and the same for every station, is FR-REL-011's; this dialog says what the Project panel already knows of the RC, the
// tickets it holds and the fixes it took since the freeze, so that the entry is there and says true things.

import { GitMerge } from "lucide-react";
import { DialogFrame } from "../dialog-frame";
import { useT, useTCount } from "../i18n/i18n";
import type { LineFacts } from "../mission/release-line-facts";
import { fixLabel, fixMark, fixStateText } from "../mission/release-line-model";
import { StateMark } from "../state-mark";
import { MoltenButton } from "../suite/button";
import { Callout } from "../suite/labels";
import { BlockCount, BlockRows, SectionBlock } from "../suite/suite";

export function RcShipsDialog({
    line,
    tag,
    trunk,
    onClose,
}: {
    line: LineFacts;
    tag: string;
    trunk: string;
    onClose: () => void;
}) {
    const t = useT();
    const tCount = useTCount();
    const fixes = line.fixes ?? [];
    return (
        <DialogFrame
            role="rc-ships"
            onEscape={onClose}
            onBackdrop={onClose}
            title={t("project.rc.ships.title", { tag })}
            subtitle={[
                line.tickets >= 0 ? tCount("project.rc.ships.tickets", line.tickets) : "",
                tCount("project.rc.ships.fixes", fixes.length),
            ]
                .filter((s) => s)
                .join(" · ")}
            widthClass="w-[640px]"
            suite
            buttons={
                <MoltenButton type="button" variant="secondary" onClick={onClose}>
                    {t("common.close")}
                </MoltenButton>
            }
        >
            <div className="flex flex-col gap-7 pt-4" data-testid="rc-ships">
                {line.tickets < 0 ? (
                    <Callout tone="warning" compact plain data-testid="rc-ships-uncounted">
                        {t("project.rc.ships.uncounted")}
                    </Callout>
                ) : null}
                <SectionBlock
                    title={t("project.rc.ships.fixesHeading")}
                    count={<BlockCount>{fixes.length}</BlockCount>}
                    icon={GitMerge}
                >
                    <BlockRows>
                        {fixes.length === 0 ? (
                            <div className="px-4 py-2.5 text-12 text-muted" data-testid="rc-ships-no-fix">
                                {t("project.rc.noFixYet")}
                            </div>
                        ) : null}
                        {fixes.map((fix) => (
                            <div
                                key={fix.ref || fix.sha}
                                className="flex items-baseline gap-2 px-4 py-2.5 text-12"
                                data-testid="rc-ships-fix"
                            >
                                <span className="shrink-0 font-mono text-muted">{fixLabel(fix)}</span>
                                <span className="min-w-0 flex-1 truncate" data-tip={fix.title}>
                                    {fix.title}
                                </span>
                                <span className="flex shrink-0 items-center gap-1.5 text-muted">
                                    <StateMark kind={fixMark(fix.state)} />
                                    {fixStateText(fix, trunk)}
                                </span>
                            </div>
                        ))}
                    </BlockRows>
                </SectionBlock>
            </div>
        </DialogFrame>
    );
}
