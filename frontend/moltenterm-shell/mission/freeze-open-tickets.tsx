// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The open tickets that keep a milestone from being frozen (FR-REL-006), with the three ways out the confirmation of the
// freeze offers for each one (FR-REL-010 AC-3): Move it to the next open milestone, Cancel it (closed as not planned, after
// a question asked in the row) or Finish it (its page opens, where it advances). "Move all" sends every one to the next
// milestone. Each is the developer's click; the engine reads the milestone again and refuses a ticket it does not hold open,
// and the confirmation reads the milestone again once an action is done, so the freeze is offered the moment none is left.

import { fireAndForget } from "@/util/util";
import { Flag, MoveRight } from "lucide-react";
import { useState } from "react";
import { useT, useTCount } from "../i18n/i18n";
import { serverErrorText } from "../i18n/server-text";
import { openWebLink } from "../open-web-link";
import { BarTool } from "../suite/bar-tool";
import { MoltenButton } from "../suite/button";
import { FactRow } from "../suite/fact-row";
import { Callout } from "../suite/labels";
import { BlockRows, DominoLoader, SectionBlock } from "../suite/suite";
import { GoldFreezePreview } from "./builds-model";
import { missionCancelTicket, missionMoveTickets } from "./mission-client";

// The "ticket" that stands for the whole list while Move all works.
const AllTickets = -1;

export function FreezeOpenTickets({
    dir,
    preview,
    onChanged,
}: {
    dir: string;
    preview: GoldFreezePreview;
    // Called once an action is over, done or not: the milestone is read again.
    onChanged: () => void;
}) {
    const t = useT();
    const tCount = useTCount();
    const [working, setWorking] = useState<number>(null);
    const [asking, setAsking] = useState<number>(null);
    const [failure, setFailure] = useState("");
    const open = preview.open ?? [];
    const blocking = preview.opencount ?? open.length;
    const next = preview.moves?.[0];
    const busy = working != null;

    const run = (which: number, action: () => Promise<unknown>) =>
        fireAndForget(async () => {
            setWorking(which);
            setAsking(null);
            setFailure("");
            try {
                await action();
            } catch (e) {
                setFailure(serverErrorText(e));
            } finally {
                setWorking(null);
                onChanged();
            }
        });
    const moveTip = (number: number) =>
        next
            ? t("mc.builds.freeze.exits.moveTip", { number, milestone: next.title })
            : t("mc.builds.freeze.exits.moveNowhere");

    return (
        <>
            <SectionBlock
                title={t("mc.builds.freeze.open", { milestone: preview.milestone })}
                count={String(blocking)}
                icon={Flag}
                tone="danger"
                summary={t("mc.builds.freeze.openSummary")}
                actions={
                    next ? (
                        <BarTool
                            label={t("mc.builds.freeze.exits.moveAll", { milestone: next.title })}
                            tip={t("mc.builds.freeze.exits.moveAllTip", { milestone: next.title })}
                            icon={MoveRight}
                            text={t("mc.builds.freeze.exits.moveAll", { milestone: next.title })}
                            disabled={busy}
                            busy={working === AllTickets}
                            onClick={() => run(AllTickets, () => missionMoveTickets(dir, 0, next.title))}
                            testId="gold-for-release-move-all"
                        />
                    ) : undefined
                }
            >
                <BlockRows>
                    <Callout tone="danger" data-testid="gold-for-release-blocked">
                        {tCount("mc.builds.freeze.blocked", blocking, { version: preview.version })}
                    </Callout>
                    {open.map((issue) => {
                        const confirming = asking === issue.number;
                        return (
                            <FactRow
                                key={issue.number}
                                density="compact"
                                data-testid="gold-for-release-open"
                                title={
                                    <MoltenButton
                                        variant="link"
                                        type="button"
                                        className="min-w-0 truncate text-left"
                                        data-tip={t("mc.builds.freeze.exits.openTip", { number: issue.number })}
                                        onClick={() => fireAndForget(() => openWebLink(issue.url))}
                                        data-testid="gold-for-release-open-issue"
                                    >
                                        <span className="font-mono">#{issue.number}</span> {issue.title}
                                    </MoltenButton>
                                }
                                facts={
                                    confirming
                                        ? [{ text: t("mc.builds.freeze.exits.cancelAsk", { number: issue.number }) }]
                                        : undefined
                                }
                                status={
                                    working === issue.number || working === AllTickets ? <DominoLoader /> : undefined
                                }
                                actions={
                                    confirming ? (
                                        <>
                                            <MoltenButton
                                                variant="ghost"
                                                size="sm"
                                                type="button"
                                                disabled={busy}
                                                onClick={() => setAsking(null)}
                                                data-testid="gold-for-release-cancel-no"
                                            >
                                                {t("mc.builds.freeze.exits.cancelNo")}
                                            </MoltenButton>
                                            <MoltenButton
                                                variant="destructive"
                                                size="sm"
                                                type="button"
                                                disabled={busy}
                                                onClick={() =>
                                                    run(issue.number, () => missionCancelTicket(dir, issue.number))
                                                }
                                                data-testid="gold-for-release-cancel-go"
                                            >
                                                {t("mc.builds.freeze.exits.cancelGo")}
                                            </MoltenButton>
                                        </>
                                    ) : (
                                        <>
                                            <MoltenButton
                                                variant="secondary"
                                                size="sm"
                                                type="button"
                                                disabled={busy || !next}
                                                data-tip={moveTip(issue.number)}
                                                onClick={() =>
                                                    run(issue.number, () =>
                                                        missionMoveTickets(dir, issue.number, next.title)
                                                    )
                                                }
                                                data-testid="gold-for-release-move"
                                            >
                                                {t("mc.builds.freeze.exits.move")}
                                            </MoltenButton>
                                            <MoltenButton
                                                variant="secondary"
                                                size="sm"
                                                type="button"
                                                disabled={busy}
                                                data-tip={t("mc.builds.freeze.exits.cancelTip", {
                                                    number: issue.number,
                                                })}
                                                onClick={() => setAsking(issue.number)}
                                                data-testid="gold-for-release-cancel"
                                            >
                                                {t("mc.builds.freeze.exits.cancel")}
                                            </MoltenButton>
                                            <MoltenButton
                                                variant="secondary"
                                                size="sm"
                                                type="button"
                                                data-tip={t("mc.builds.freeze.exits.finishTip", {
                                                    number: issue.number,
                                                })}
                                                onClick={() => fireAndForget(() => openWebLink(issue.url))}
                                                data-testid="gold-for-release-finish"
                                            >
                                                {t("mc.builds.freeze.exits.finish")}
                                            </MoltenButton>
                                        </>
                                    )
                                }
                            />
                        );
                    })}
                    {failure ? (
                        <Callout tone="danger" data-testid="gold-for-release-exit-failure">
                            {failure}
                        </Callout>
                    ) : null}
                </BlockRows>
            </SectionBlock>
            <div className="flex flex-col gap-1.5" data-testid="gold-for-release-exit-notes">
                {next ? (
                    <Callout compact plain>
                        {t("mc.builds.freeze.exits.noteMove", { milestone: next.title })}
                    </Callout>
                ) : null}
                <Callout compact plain>
                    {t("mc.builds.freeze.exits.noteFinish")}
                </Callout>
            </div>
        </>
    );
}
