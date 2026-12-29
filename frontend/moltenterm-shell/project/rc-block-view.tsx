// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The RC's block under the line map (FR-REL-010, DS-REL-009): the fixes the RC took and where each carry to the trunk stands,
// and the tickets of the frozen milestone that reached the trunk after the freeze and that the RC lacks. It folds on its
// line while nothing waits for the developer, and opens as soon as something does (a carry that conflicts, a ticket to
// carry). It is loaded with the first RC only: rc-block.tsx decides whether it is there.

import { GitMerge, Snowflake } from "lucide-react";
import { useEffect, useState } from "react";
import { useT, useTCount } from "../i18n/i18n";
import { CarryToLineButton, HandToAgentButton } from "../mission/line-carry-actions";
import { fixMark, fixStateText, rcBlock, rcBlockCount } from "../mission/release-line-model";
import { StateMark } from "../state-mark";
import { FactRow, type Fact } from "../suite/fact-row";
import { GroupHeader } from "../suite/group-header";
import { BlockCount, BlockRows, SectionBlock } from "../suite/suite";
import { when } from "../time-format";
import type { ProjectCardProps } from "./project-context";

export function RcBlockView({ project, snapshot }: ProjectCardProps) {
    const t = useT();
    const tCount = useTCount();
    const line = snapshot?.line;
    const block = line ? rcBlock(line) : null;
    const [open, setOpen] = useState(block?.open ?? false);
    const waiting = block?.open ?? false;
    useEffect(() => {
        setOpen(waiting);
    }, [waiting]);
    if (line == null || block == null) {
        return null;
    }
    const trunk = line.trunk || snapshot?.git?.trunk || "develop";
    const fixFacts = (at: string | undefined): Fact[] => {
        const day = at ? when(at, "day") : "";
        return [
            {
                icon: <GitMerge aria-hidden />,
                text: day ? t("project.rc.mergedOn", { when: day }) : t("project.rc.merged"),
            },
        ];
    };
    return (
        <SectionBlock
            title={t("project.rc.title", { version: line.version })}
            icon={GitMerge}
            count={<BlockCount data-testid="rc-block-count">{rcBlockCount(block)}</BlockCount>}
            collapsible
            open={open}
            onToggle={setOpen}
            summary={t("project.rc.summary", { trunk })}
            className="mt-4 min-w-0"
            data-testid="rc-block"
            data-waiting={block.waiting > 0 ? "" : undefined}
        >
            <GroupHeader form="band" first title={t("project.rc.fixesHeading")} count={block.fixes.length} />
            <BlockRows>
                {block.fixes.length === 0 ? (
                    <div className="px-4 py-2.5 text-12 text-muted" data-testid="rc-block-no-fix">
                        {t("project.rc.noFixYet")}
                    </div>
                ) : null}
                {block.fixes.map((fix) => (
                    <FactRow
                        key={fix.ref || fix.sha}
                        density="compact"
                        data-testid="rc-block-fix"
                        title={`${fix.ticket ? `#${fix.ticket} ` : ""}${fix.title}`}
                        facts={fixFacts(fix.at)}
                        status={
                            <>
                                <StateMark kind={fixMark(fix.state)} />
                                {fixStateText(fix, trunk)}
                            </>
                        }
                        actions={
                            fix.state === "conflict" ? (
                                <HandToAgentButton dir={project.dir} line={line.name} trunk={trunk} fix={fix} />
                            ) : null
                        }
                    />
                ))}
            </BlockRows>
            {block.offers.length > 0 ? (
                <>
                    <GroupHeader
                        form="band"
                        title={t("project.rc.offersHeading", { version: line.version, trunk })}
                        count={block.offers.length}
                    />
                    <BlockRows>
                        {block.offers.map((offer) => (
                            <FactRow
                                key={offer.ticket}
                                density="compact"
                                data-testid="rc-block-offer"
                                title={`#${offer.ticket} ${offer.title}`}
                                facts={[
                                    {
                                        icon: <Snowflake aria-hidden />,
                                        text: t("project.rc.notInRc"),
                                    },
                                    {
                                        text: tCount("project.rc.commits", offer.commits.length),
                                    },
                                ]}
                                status={
                                    <>
                                        <StateMark kind={offer.state === "carrying" ? "running" : "waiting"} />
                                        {offer.state === "carrying" && offer.carry
                                            ? t("project.rc.offerCarrying", { pr: offer.carry.number })
                                            : t("project.rc.offerPending")}
                                    </>
                                }
                                actions={
                                    offer.state === "pending" ? (
                                        <CarryToLineButton dir={project.dir} ticket={offer.ticket} />
                                    ) : null
                                }
                            />
                        ))}
                    </BlockRows>
                </>
            ) : null}
        </SectionBlock>
    );
}
