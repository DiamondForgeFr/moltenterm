// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The changes of a turn, for review (FR-CONV-002, #3069, AC-7): what the answer leaves out of itself. One control under the
// answer opens this, with the lines added and removed; the files are listed here and each one unfolds to its diffs, which a
// click copies as the new code. Loaded when the control is first used.

import { ChevronDown, ChevronRight } from "lucide-react";
import { useState } from "react";
import { DialogFrame } from "../dialog-frame";
import { useT, useTCount } from "../i18n/i18n";
import { MoltenButton } from "../suite/button";
import { Tag } from "../suite/labels";
import { newCodeOf } from "./conversation-copy";
import { ConvTurn } from "./conversation-model";
import { CopyButton, CutNote, DiffView } from "./conversation-parts";
import { ChangedFile, changesOf, filesPastKept, turnLines } from "./conversation-steps";

function FileChange({ file }: { file: ChangedFile }) {
    const t = useT();
    const [shown, setShown] = useState(false);
    return (
        <li className="mt-conv-file" data-testid="conversation-file">
            <button
                type="button"
                className="mt-conv-step-line"
                aria-expanded={shown}
                onClick={() => setShown(!shown)}
                data-testid="conversation-file-toggle"
            >
                <span className="mt-conv-step-mark">
                    {shown ? <ChevronDown aria-hidden /> : <ChevronRight aria-hidden />}
                </span>
                <span className="mt-conv-step-title mt-conv-edit-path" data-tip={file.path}>
                    {file.path}
                </span>
                <span className="mt-conv-step-meta">
                    {file.created ? <Tag>{t("conversation.edit.added")}</Tag> : null}
                    {file.deleted ? <Tag>{t("conversation.edit.deleted")}</Tag> : null}
                    <span className="mt-conv-tool-diff">
                        {file.added > 0 ? <span className="mt-conv-tool-added">+{file.added}</span> : null}
                        {file.removed > 0 ? <span className="mt-conv-tool-removed">−{file.removed}</span> : null}
                    </span>
                </span>
            </button>
            {shown ? (
                <div className="mt-conv-detail">
                    {file.edits.map((edit, i) =>
                        edit.diff ? (
                            <div key={i} className="mt-conv-hold">
                                <DiffView diff={edit.diff} />
                                {edit.cut ? <CutNote /> : null}
                                <div className="mt-conv-tools">
                                    <CopyButton
                                        text={() => newCodeOf(edit.diff)}
                                        label={t("conversation.copy.code")}
                                        testId="conversation-copy-code"
                                    />
                                </div>
                            </div>
                        ) : null
                    )}
                </div>
            ) : null}
        </li>
    );
}

export function ConversationChanges({ turn, onClose }: { turn: ConvTurn; onClose: () => void }) {
    const t = useT();
    const tc = useTCount();
    const files = changesOf(turn);
    const past = filesPastKept(turn);
    const lines = turnLines(turn);
    return (
        <DialogFrame
            role="conversation-changes"
            title={t("conversation.changes.title")}
            subtitle={tc("conversation.changes.summary", files.length + past, {
                added: lines.added,
                removed: lines.removed,
            })}
            subtitleWraps
            wide
            fill
            onEscape={onClose}
            onBackdrop={onClose}
            buttons={
                <MoltenButton type="button" variant="secondary" onClick={onClose} autoFocus>
                    {t("common.close")}
                </MoltenButton>
            }
        >
            {files.length === 0 ? (
                <div className="text-muted" data-testid="conversation-changes-none">
                    {t("conversation.changes.none")}
                </div>
            ) : (
                <>
                    <ul className="mt-conv-files" aria-label={tc("conversation.changes.files", files.length)}>
                        {files.map((file) => (
                            <FileChange key={file.path} file={file} />
                        ))}
                    </ul>
                    {past > 0 ? (
                        <div className="text-muted" data-testid="conversation-changes-past">
                            {tc("conversation.changes.past", past)}
                        </div>
                    ) : null}
                </>
            )}
        </DialogFrame>
    );
}
