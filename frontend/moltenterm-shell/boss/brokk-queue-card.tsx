// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// What Brokk puts in his talk window about the queue (FR-MC-055, #2986): the question about a project that joined it with
// the replies as buttons, and the priorities his agent proposed (`molten queue propose`) with their Confirm and Cancel. It is
// his window's, in the look of his answers and of the authorisation that asks once more. The priorities are written here, by
// the developer's click, through the window: his agent has no way to do it, and a Confirm after the list changed meanwhile is
// refused by the engine, never applied over it.

import { globalStore } from "@/app/store/jotaiStore";
import { useAtomValue } from "jotai";
import { useState } from "react";
import { refusalReason } from "../agent-queue/queue-answer";
import { MaxEntries, type Priorities, type PriorityEntry, type ShownProposal } from "../agent-queue/queue-model";
import { QueueManager } from "../agent-queue/queue-store";
import { useT, useTCount } from "../i18n/i18n";
import { MoltenButton } from "../suite/button";
import { AgentsViewModel } from "./brokk-agents-view";
import { answeredWithRest, placedBeforeLast } from "./brokk-queue-edit";
import { entryName, plainProjectNames } from "./brokk-queue-model";
import { questionWhat } from "./brokk-tip-words";

// The list as the card says it: "Atelier 2.4.0, Billing #93, then the rest".
export function listText(prio: Priorities, t: (key: string) => string): string {
    if (prio.entries.length === 0) {
        return t("boss.queue.card.none");
    }
    const names = prio.entries.map((entry) => entryName(entry, plainProjectNames));
    return [...names, t("boss.queue.card.listEnd")].join(", ");
}

// What moves, counted from the proposal's moves: "2 tasks move up, 1 task moves down".
export function movesText(
    proposal: ShownProposal,
    t: (key: string) => string,
    tc: (key: string, count: number) => string
): string {
    const up = proposal.moves.filter((move) => move.to < move.from).length;
    const down = proposal.moves.filter((move) => move.to > move.from).length;
    const parts = [up > 0 ? tc("boss.queue.card.up", up) : "", down > 0 ? tc("boss.queue.card.down", down) : ""].filter(
        (part) => part !== ""
    );
    return parts.length > 0 ? parts.join(", ") : t("boss.queue.card.noMove");
}

export function QueueTalkCard({ name }: { name: string }) {
    const t = useT();
    const tc = useTCount();
    const manager = QueueManager.getInstance();
    const view = AgentsViewModel.getInstance();
    const proposed = useAtomValue(manager.proposedAtom, { store: globalStore });
    const question = useAtomValue(view.questionAtom, { store: globalStore });
    const note = useAtomValue(view.noteAtom, { store: globalStore });
    const snapshot = useAtomValue(manager.snapshotAtom, { store: globalStore });
    const [busy, setBusy] = useState(false);
    const by = proposed?.by != null && proposed.by !== "" ? proposed.by : t("boss.queue.card.anAgent");

    const confirm = async () => {
        if (proposed == null || busy) {
            return;
        }
        setBusy(true);
        const answer = await manager.confirmProposal(proposed);
        setBusy(false);
        if (answer?.status === "saved") {
            view.say(t("boss.queue.card.applied"));
            return;
        }
        if (answer?.status === "conflict") {
            view.say(t("boss.queue.card.conflict"));
            await manager.dismissProposal();
            return;
        }
        view.say(t("boss.queue.card.failed", { reason: refusalReason(answer, t) }));
    };

    const cancel = async () => {
        await manager.dismissProposal();
        view.say(t("boss.queue.card.kept"));
    };

    const write = async (prio: Priorities, done: string) => {
        setBusy(true);
        const answer = await manager.setPriorities(prio);
        setBusy(false);
        view.closeQuestion();
        if (answer?.status === "saved") {
            view.say(done);
            return;
        }
        view.say(
            answer?.status === "conflict"
                ? t("boss.queue.ask.changed")
                : t("boss.queue.ask.failed", { reason: refusalReason(answer, t) })
        );
    };

    const prio = snapshot.priorities;
    const project = question != null ? plainProjectNames(question.dir).name : "";
    const last: PriorityEntry = prio.entries[prio.entries.length - 1];
    const withRest = () => write(answeredWithRest(prio, question.dir), t("boss.queue.ask.kept", { project }));
    const before = () =>
        write(
            placedBeforeLast(prio, question.dir),
            t("boss.queue.ask.placed", { project, name: entryName(last, plainProjectNames) })
        );
    const edit = () => {
        const dir = question.dir;
        view.closeQuestion();
        view.openQueue({ dir, edit: true });
    };
    const canPlace = last != null && prio.entries.length < MaxEntries;

    return (
        <>
            {question != null ? (
                <div className="mt-brokk-msg" data-role="brokk" data-testid="brokk-queue-question">
                    <span className="sr-only">{name}: </span>
                    <div className="mt-brokk-msg-text">
                        {t("boss.queue.ask.projectTalk", { what: questionWhat(question), project })}
                    </div>
                    <div
                        className="mt-brokk-acts"
                        role="group"
                        aria-label={t("boss.panel.talk.actionsLabel", { name })}
                        data-testid="brokk-queue-replies"
                    >
                        <MoltenButton
                            type="button"
                            size="sm"
                            className="rounded-6"
                            data-testid="brokk-queue-rest"
                            disabled={busy}
                            onClick={withRest}
                        >
                            {t("boss.queue.ask.withRest")}
                        </MoltenButton>
                        {canPlace ? (
                            <MoltenButton
                                type="button"
                                size="sm"
                                className="rounded-6"
                                data-testid="brokk-queue-before"
                                disabled={busy}
                                onClick={before}
                            >
                                {t("boss.queue.ask.before", { name: entryName(last, plainProjectNames) })}
                            </MoltenButton>
                        ) : null}
                        <MoltenButton
                            type="button"
                            size="sm"
                            className="rounded-6"
                            data-testid="brokk-queue-edit"
                            disabled={busy}
                            onClick={edit}
                        >
                            {t("boss.queue.ask.edit")}
                        </MoltenButton>
                    </div>
                </div>
            ) : null}
            {proposed != null ? (
                <div className="mt-brokk-msg" data-role="brokk" data-testid="brokk-queue-card">
                    <div
                        className="mt-brokk-acts"
                        role="group"
                        aria-label={t("boss.queue.card.label", { name: by })}
                        data-testid="brokk-queue-proposal"
                    >
                        <div className="mt-brokk-ask" role="status" data-testid="brokk-queue-ask">
                            {t("boss.queue.card.change", { by, list: listText(proposed.priorities, t) })}{" "}
                            {t("boss.queue.card.summary", {
                                moves: movesText(proposed, t, tc),
                                stops: t("boss.queue.card.nothingStops"),
                            })}
                        </div>
                        <MoltenButton
                            type="button"
                            variant="primary"
                            size="sm"
                            className="rounded-6"
                            data-testid="brokk-queue-confirm"
                            disabled={busy}
                            onClick={confirm}
                        >
                            {t("boss.queue.card.confirm")}
                        </MoltenButton>
                        <MoltenButton
                            type="button"
                            size="sm"
                            className="rounded-6"
                            data-testid="brokk-queue-cancel"
                            disabled={busy}
                            onClick={cancel}
                        >
                            {t("boss.queue.card.cancel")}
                        </MoltenButton>
                    </div>
                </div>
            ) : null}
            {note != null && proposed == null ? (
                <div className="mt-brokk-msg" data-role="brokk" data-testid="brokk-queue-note">
                    <span className="sr-only">{name}: </span>
                    <div className="mt-brokk-msg-text" role="status">
                        {note}
                    </div>
                </div>
            ) : null}
        </>
    );
}
