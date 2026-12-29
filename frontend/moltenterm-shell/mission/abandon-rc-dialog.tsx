// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The confirmation of "Abandon the RC" (FR-REL-010 AC-3): it says before anything is deleted what goes (the branch of the
// RC, its freeze record) and what stays (the fixes, which are on the trunk). While the RC holds a fix the trunk lacks
// (FR-REL-006) the button is off and the warning says why; the server refuses all the same, as `molten release unfreeze`
// does, and its sentence is shown when a fix reached the RC since the panel last read it.

import { fireAndForget } from "@/util/util";
import { Snowflake } from "lucide-react";
import { useState } from "react";
import { DialogFrame } from "../dialog-frame";
import { useT, useTCount } from "../i18n/i18n";
import { serverErrorText } from "../i18n/server-text";
import { MoltenButton } from "../suite/button";
import { Callout } from "../suite/labels";
import { DominoLoader } from "../suite/suite";
import { missionUnfreezeLine } from "./mission-client";

export function AbandonRcDialog({
    dir,
    version,
    trunk,
    line,
    notOnTrunk,
    onClose,
    onDone,
}: {
    dir: string;
    version: string;
    trunk: string;
    // The branch of the RC, named where git is the subject.
    line: string;
    // The fixes the RC holds that the trunk lacks: the server refuses while there is one.
    notOnTrunk: number;
    onClose: () => void;
    onDone: () => void;
}) {
    const t = useT();
    const tCount = useTCount();
    const [busy, setBusy] = useState(false);
    const [failure, setFailure] = useState("");
    const abandon = () =>
        fireAndForget(async () => {
            setBusy(true);
            setFailure("");
            try {
                await missionUnfreezeLine(dir, version);
                onDone();
            } catch (e) {
                setFailure(serverErrorText(e));
            } finally {
                setBusy(false);
            }
        });
    return (
        <DialogFrame
            role="abandon-rc"
            onEscape={busy ? undefined : onClose}
            onBackdrop={busy ? undefined : onClose}
            title={t("project.rc.abandon.title", { version })}
            subtitle={t("project.rc.abandon.subtitle")}
            subtitleWraps
            widthClass="w-[560px]"
            suite
            buttons={
                <>
                    <span className="mr-auto text-11 text-muted">{t("project.rc.abandon.nothingBefore")}</span>
                    <MoltenButton variant="secondary" type="button" onClick={onClose} disabled={busy}>
                        {t("common.close")}
                    </MoltenButton>
                    <MoltenButton
                        variant="destructive"
                        type="button"
                        disabled={busy || notOnTrunk > 0}
                        aria-busy={busy}
                        onClick={abandon}
                        data-testid="abandon-rc-go"
                        className="inline-flex items-center gap-1.5"
                    >
                        {busy ? <DominoLoader className="mr-0.5" /> : <Snowflake className="size-3.5" aria-hidden />}
                        {t("project.rc.abandon.go", { version })}
                    </MoltenButton>
                </>
            }
        >
            <div className="flex flex-col gap-4 pt-4" data-testid="abandon-rc">
                <Callout compact plain>
                    {t("project.rc.abandon.note", { version, trunk, line })}
                </Callout>
                {notOnTrunk > 0 ? (
                    <Callout tone="warning" data-testid="abandon-rc-unsafe">
                        {tCount("project.rc.abandon.unsafe", notOnTrunk, { trunk })}
                    </Callout>
                ) : null}
                {failure ? (
                    <Callout tone="danger" data-testid="abandon-rc-failure">
                        {failure}
                    </Callout>
                ) : null}
            </div>
        </DialogFrame>
    );
}
