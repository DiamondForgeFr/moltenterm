// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The open tickets that keep a milestone from being frozen (FR-REL-006), or its release from leaving (FR-REL-011), with the
// three ways out the confirmation of the freeze offers for each one (FR-REL-010 AC-3): Move it to the next open milestone,
// Cancel it (closed as not planned, after a question asked in the row) or Finish it (its page opens, where it advances).
// "Move all" sends every one to the next milestone. Each is the developer's click; the engine reads the milestone again and
// refuses a ticket it does not hold open, and the caller reads the milestone again once an action is done, so the freeze or
// the release is offered the moment none is left. The same block serves both: only its words and the milestone it acts on
// differ (the release's is the one of the open line, named by its version).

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
import { ago } from "../time-format";
import { missionCancelTicket, missionMoveTickets } from "./mission-client";
import type { MilestoneTarget, OpenShipTicket } from "./release-ships";

// The "ticket" that stands for the whole list while Move all works.
const AllTickets = -1;

// What the block needs of a milestone: the freeze preview and the report of what a line ships both have it.
export type OpenTicketsFacts = {
    // The public version, and the title of the milestone that holds the open tickets.
    version: string;
    milestone: string;
    open: OpenShipTicket[];
    // The open milestones an open ticket can move to, the next one first.
    moves?: MilestoneTarget[];
    opencount?: number;
};

export function FreezeOpenTickets({
    dir,
    preview,
    onChanged,
    release,
}: {
    dir: string;
    preview: OpenTicketsFacts;
    // Called once an action is over, done or not: the milestone is read again.
    onChanged: () => void;
    // The tickets keep the public release of the open line of that version from leaving, instead of a freeze.
    release?: { version: string };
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
    const releasing = release != null;
    const ids = releasing ? "ships-open" : "gold-for-release";
    const words = releasing ? "mc.release.ships.exits" : "mc.builds.freeze.exits";
    const w = (name: string, vars?: Record<string, string | number>) => t(`${words}.${name}`, vars);
    const version = release?.version;
    const now = Date.now();
    const factsOf = (issue: OpenShipTicket) => {
        if (!releasing || !issue.createdat) {
            return undefined;
        }
        const when = ago(issue.createdat, now);
        return [
            {
                text: issue.assignees?.length
                    ? t("mc.release.ships.openedAssigned", { when, names: issue.assignees.join(", ") })
                    : t("mc.release.ships.openedNobody", { when }),
            },
        ];
    };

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
    const moveTip = (number: number) => (next ? w("moveTip", { number, milestone: next.title }) : w("moveNowhere"));

    return (
        <>
            <SectionBlock
                title={
                    releasing
                        ? t("mc.release.ships.blockTitle")
                        : t("mc.builds.freeze.open", { milestone: preview.milestone })
                }
                count={String(blocking)}
                icon={Flag}
                tone="danger"
                summary={releasing ? t("mc.release.ships.blockSummary") : t("mc.builds.freeze.openSummary")}
                actions={
                    next ? (
                        <BarTool
                            label={w("moveAll", { milestone: next.title })}
                            tip={w("moveAllTip", { milestone: next.title })}
                            icon={MoveRight}
                            text={w("moveAll", { milestone: next.title })}
                            disabled={busy}
                            busy={working === AllTickets}
                            onClick={() => run(AllTickets, () => missionMoveTickets(dir, 0, next.title, version))}
                            testId={`${ids}-move-all`}
                        />
                    ) : undefined
                }
            >
                <BlockRows>
                    <Callout tone="danger" data-testid={`${ids}-blocked`}>
                        {releasing
                            ? tCount("mc.release.ships.blocked", blocking, {
                                  version: preview.version,
                                  milestone: preview.milestone,
                              })
                            : tCount("mc.builds.freeze.blocked", blocking, { version: preview.version })}
                    </Callout>
                    {open.map((issue) => {
                        const confirming = asking === issue.number;
                        return (
                            <FactRow
                                key={issue.number}
                                density="compact"
                                data-testid={`${ids}-open`}
                                title={
                                    <MoltenButton
                                        variant="link"
                                        type="button"
                                        className="min-w-0 truncate text-left"
                                        data-tip={w("openTip", { number: issue.number })}
                                        onClick={() => fireAndForget(() => openWebLink(issue.url))}
                                        data-testid={`${ids}-open-issue`}
                                    >
                                        <span className="font-mono">#{issue.number}</span> {issue.title}
                                    </MoltenButton>
                                }
                                facts={
                                    confirming ? [{ text: w("cancelAsk", { number: issue.number }) }] : factsOf(issue)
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
                                                data-testid={`${ids}-cancel-no`}
                                            >
                                                {w("cancelNo")}
                                            </MoltenButton>
                                            <MoltenButton
                                                variant="destructive"
                                                size="sm"
                                                type="button"
                                                disabled={busy}
                                                onClick={() =>
                                                    run(issue.number, () =>
                                                        missionCancelTicket(dir, issue.number, version)
                                                    )
                                                }
                                                data-testid={`${ids}-cancel-go`}
                                            >
                                                {w("cancelGo")}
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
                                                        missionMoveTickets(dir, issue.number, next.title, version)
                                                    )
                                                }
                                                data-testid={`${ids}-move`}
                                            >
                                                {w("move")}
                                            </MoltenButton>
                                            <MoltenButton
                                                variant="secondary"
                                                size="sm"
                                                type="button"
                                                disabled={busy}
                                                data-tip={w("cancelTip", {
                                                    number: issue.number,
                                                })}
                                                onClick={() => setAsking(issue.number)}
                                                data-testid={`${ids}-cancel`}
                                            >
                                                {w("cancel")}
                                            </MoltenButton>
                                            <MoltenButton
                                                variant="secondary"
                                                size="sm"
                                                type="button"
                                                data-tip={w("finishTip", {
                                                    number: issue.number,
                                                })}
                                                onClick={() => fireAndForget(() => openWebLink(issue.url))}
                                                data-testid={`${ids}-finish`}
                                            >
                                                {w("finish")}
                                            </MoltenButton>
                                        </>
                                    )
                                }
                            />
                        );
                    })}
                    {failure ? (
                        <Callout tone="danger" data-testid={`${ids}-exit-failure`}>
                            {failure}
                        </Callout>
                    ) : null}
                </BlockRows>
            </SectionBlock>
            <div className="flex flex-col gap-1.5" data-testid={`${ids}-exit-notes`}>
                {next ? (
                    <Callout compact plain>
                        {w("noteMove", { milestone: next.title })}
                    </Callout>
                ) : null}
                <Callout compact plain>
                    {w("noteFinish")}
                </Callout>
            </div>
        </>
    );
}
