// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The outdated terminal's update (FR-SHELL-041, DS-SHELL-076). Update terminal is a suggestion of the command panel
// (FR-SHELL-052, header/header-proposals.ts); the header hosts its dialog. Choosing it checks first: an idle shell is
// updated at once; an agent asks once; a busy terminal says what to finish first. The result shows in the same dialog
// only when there is something to say.

import { fireAndForget } from "@/util/util";
import { useAtomValue } from "jotai";
import { useState } from "react";
import { DialogFrame } from "../dialog-frame";
import { useProposalRequest } from "../header/header-proposals";
import { t as translate, useT } from "../i18n/i18n";
import { serverErrorText } from "../i18n/server-text";
import { MoltenButton } from "../suite/button";
import { DominoLoader } from "../suite/suite";
import { OptionNames } from "./option-names";
import { OutdatedReason, restartDialogSubtitle, TermUpdateOutcome } from "./termupdate-model";
import { TermUpdates } from "./termupdate-store";
import { termupdateMessage } from "./termupdate-text";

type DialogState = { kind: "confirm" | "result"; outcome: TermUpdateOutcome };

export function TermUpdateHost({ blockId }: { blockId: string }) {
    const outdated = useAtomValue(TermUpdates.getInstance().blockAtom(blockId));
    const [pending, setPending] = useState(false);
    const [dialog, setDialog] = useState<DialogState>(null);
    const store = TermUpdates.getInstance();
    const finish = (outcome: TermUpdateOutcome) => {
        if ((outcome.status === "updated" && !outcome.guessed) || outcome.status === "uptodate") {
            setDialog(null);
            return;
        }
        // An agent started between the check and the update: it still needs the user's yes.
        setDialog({ kind: outcome.status === "needconfirm" ? "confirm" : "result", outcome });
    };
    const run = (confirmed: boolean, accepted?: string[]) =>
        fireAndForget(async () => {
            setPending(true);
            try {
                finish(await store.run(blockId, confirmed, accepted));
            } catch (e) {
                finish({
                    status: "failed",
                    message: translate("termupdate.failedUpdate", { error: serverErrorText(e) }),
                });
            } finally {
                setPending(false);
            }
        });
    const start = () =>
        fireAndForget(async () => {
            setPending(true);
            let outcome: TermUpdateOutcome;
            try {
                outcome = await store.check(blockId);
            } catch (e) {
                outcome = {
                    status: "failed",
                    message: translate("termupdate.failedCheck", { error: serverErrorText(e) }),
                };
            }
            setPending(false);
            if (outcome.status === "ready") {
                run(false);
                return;
            }
            setDialog({ kind: outcome.status === "needconfirm" ? "confirm" : "result", outcome });
        });
    useProposalRequest(blockId, "termupdate", () => {
        if (outdated != null && !pending) {
            start();
        }
    });
    if (dialog == null) {
        return null;
    }
    return (
        <TermUpdateDialog
            state={dialog}
            reason={outdated?.reason}
            pending={pending}
            onConfirm={() => run(true, dialog.outcome.losses)}
            onClose={() => setDialog(null)}
        />
    );
}

export function TermUpdateDialog({
    state,
    reason,
    pending,
    onConfirm,
    onClose,
}: {
    state: DialogState;
    reason: OutdatedReason;
    pending: boolean;
    onConfirm: () => void;
    onClose: () => void;
}) {
    const t = useT();
    const { outcome } = state;
    const name = outcome.agentname || outcome.agent || t("termupdate.theAgent");
    if (state.kind === "confirm") {
        // What the restart would lose is read before it is agreed to: Enter then cancels.
        const loses = outcome.losses?.length > 0;
        return (
            <DialogFrame
                role="molten-termupdate-dialog"
                onEscape={pending ? undefined : onClose}
                title={t("termupdate.dialog.title", { agent: name })}
                subtitle={restartDialogSubtitle(reason)}
                trapFocus
                buttons={
                    <>
                        <MoltenButton type="button" onClick={onClose} disabled={pending} autoFocus={loses}>
                            {t("common.cancel")}
                        </MoltenButton>
                        <MoltenButton
                            type="button"
                            variant="primary"
                            onClick={onConfirm}
                            disabled={pending}
                            autoFocus={!loses}
                        >
                            {pending ? <DominoLoader className="mr-1.5" /> : null}
                            {t("termupdate.dialog.restart", { agent: name })}
                        </MoltenButton>
                    </>
                }
            >
                {loses ? (
                    <p className="text-warning" data-role="molten-termupdate-losses">
                        <OptionNames text={termupdateMessage(outcome)} />
                    </p>
                ) : null}
                <p className="text-secondary">{t("termupdate.dialog.body", { agent: name })}</p>
                <p className="text-muted">{t("termupdate.dialog.note", { agent: name })}</p>
            </DialogFrame>
        );
    }
    const title =
        outcome.status === "updated"
            ? t("termupdate.result.updated")
            : outcome.status === "busy" || outcome.status === "agentbusy"
              ? t("termupdate.result.notNow")
              : t("termupdate.result.notUpdated");
    return (
        <DialogFrame
            role="molten-termupdate-dialog"
            onEscape={pending ? undefined : onClose}
            title={title}
            onBackdrop={onClose}
            buttons={
                <MoltenButton type="button" onClick={onClose} autoFocus>
                    {t("common.close")}
                </MoltenButton>
            }
        >
            <p className="text-secondary" data-role="molten-termupdate-message">
                {termupdateMessage(outcome)}
            </p>
            {outcome.command && outcome.status !== "updated" ? (
                <pre className="rounded-4 border border-border bg-sink/30 px-2 py-1.5 font-mono text-11 text-secondary select-text">
                    {outcome.command}
                </pre>
            ) : null}
        </DialogFrame>
    );
}
