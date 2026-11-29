// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The gold update (#64): a status bar button when a newer gold is delivered, and the dialog that shows what changed,
// what a restart stops, and lets the user choose when.

import { globalStore } from "@/app/store/jotaiStore";
import { fireAndForget } from "@/util/util";
import { useAtomValue } from "jotai";
import { useEffect, useState } from "react";
import { DialogFrame } from "../dialog-frame";
import { useT } from "../i18n/i18n";
import { readableSubject } from "../mission/versions";
import { MoltenButton } from "../suite/button";
import { Callout } from "../suite/labels";
import { DominoLoader } from "../suite/suite";
import { when } from "../time-format";
import { groupNotes, restartWarning, TerminalSummary, updateLabel } from "./update-model";
import { GoldUpdateModel, readTerminals } from "./update-store";

function NoteList({ title, notes }: { title: string; notes: { sha: string; subject: string }[] }) {
    if (notes.length === 0) {
        return null;
    }
    return (
        <div className="mt-2">
            <div className="mb-0.5 text-11 font-semibold tracking-wide text-muted uppercase">{title}</div>
            <ul className="flex flex-col gap-0.5 text-12">
                {notes.map((n) => {
                    const s = readableSubject(n.subject);
                    return (
                        <li key={n.sha} className="truncate" data-tip={n.subject}>
                            {s.ticket ? <span className="text-muted">#{s.ticket} </span> : null}
                            {s.text}
                        </li>
                    );
                })}
            </ul>
        </div>
    );
}

function UpdateDialog() {
    const t = useT();
    const model = GoldUpdateModel.getInstance();
    const offer = useAtomValue(model.offerAtom);
    const busy = useAtomValue(model.busyAtom);
    const error = useAtomValue(model.errorAtom);
    const [terminals, setTerminals] = useState<TerminalSummary>(null);
    useEffect(() => {
        fireAndForget(async () => setTerminals(await readTerminals()));
    }, []);
    if (offer == null) {
        return null;
    }
    const groups = groupNotes(offer.notes);
    const close = () => globalStore.set(model.dialogOpenAtom, false);
    return (
        <DialogFrame
            role="gold-update"
            title={t("update.dialog.title")}
            subtitle={t("update.dialog.built", {
                label: updateLabel(offer),
                date: when(offer.builtAt),
            })}
            widthClass="w-[520px]"
            onBackdrop={close}
            onEscape={close}
            buttons={
                <>
                    <MoltenButton
                        variant="ghost"
                        type="button"
                        onClick={() => model.skip(offer)}
                        className="mr-auto px-2 py-1"
                    >
                        {t("update.dialog.skip")}
                    </MoltenButton>
                    <MoltenButton
                        variant="secondary"
                        type="button"
                        disabled={busy}
                        onClick={() => fireAndForget(() => model.apply(offer, "quit"))}
                    >
                        {t("update.dialog.onQuit")}
                    </MoltenButton>
                    <MoltenButton
                        variant="primary"
                        type="button"
                        disabled={busy}
                        onClick={() => fireAndForget(() => model.apply(offer, "now"))}
                    >
                        {busy ? <DominoLoader className="mr-1.5" /> : null}
                        {busy ? t("update.dialog.preparing") : t("update.dialog.now")}
                    </MoltenButton>
                </>
            }
        >
            <div>
                {offer.notes.length === 0 ? (
                    <div className="text-12 text-muted">{t("update.dialog.noChange")}</div>
                ) : null}
                <NoteList title={t("update.dialog.new")} notes={groups.features} />
                <NoteList title={t("update.dialog.fixed")} notes={groups.fixes} />
                <NoteList title={t("update.dialog.other")} notes={groups.other} />
                <Callout tone="warning" plain className="mt-3">
                    <div className="text-primary">
                        {terminals ? null : <DominoLoader className="mr-1.5" />}
                        {terminals ? restartWarning(terminals) : t("update.dialog.lookingTerminals")}
                    </div>
                    {terminals?.running.length ? (
                        <ul className="mt-1 flex flex-col gap-0.5 font-mono text-11 text-secondary">
                            {terminals.running.map((term, i) => (
                                <li key={i} className="truncate">
                                    {term.workspace}
                                    {term.tab ? ` · ${term.tab}` : ""} — {term.command}
                                </li>
                            ))}
                        </ul>
                    ) : null}
                    <div className="mt-1 text-11 text-muted">{t("update.dialog.kept")}</div>
                </Callout>
                {error ? <div className="mt-2 text-12 text-danger">{error}</div> : null}
            </div>
        </DialogFrame>
    );
}

// The status bar's update button, and the dialog when it is open.
export function GoldUpdateButton() {
    const t = useT();
    const model = GoldUpdateModel.getInstance();
    const offer = useAtomValue(model.offerAtom);
    const open = useAtomValue(model.dialogOpenAtom);
    const pendingOnQuit = useAtomValue(model.pendingOnQuitAtom);
    useEffect(() => model.start(), []);
    if (offer == null) {
        return null;
    }
    return (
        <>
            <button
                type="button"
                onClick={() => globalStore.set(model.dialogOpenAtom, true)}
                data-tip={
                    pendingOnQuit
                        ? t("update.button.onQuitTitle")
                        : t("update.button.title", { label: updateLabel(offer) })
                }
                className="flex cursor-pointer items-center gap-1 rounded-6 border border-accent/60 px-1.5 leading-[16px] text-primary hover:bg-accent/15"
            >
                <i className="fa fa-solid fa-circle-arrow-up text-11 text-accent" />
                {pendingOnQuit ? t("update.button.onQuit") : t("update.button.update")}
            </button>
            {open ? <UpdateDialog /> : null}
        </>
    );
}
