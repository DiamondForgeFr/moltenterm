// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The tune's nudge (#2983, FR-MC-052 AC-4): one line at the top of the CI/CD panel, once per change (the repository became
// public or private, a machine of the project was added or is gone, a job waits for a heavy-work slot in most of its runs).
// It is a line and nothing else: it opens no tab, no dialog and sends no notification, and the backend says a change once,
// until the developer answers it (Tune, or Not now). It is read when the panel shows and when what it rests on moves, never on
// a timer of its own.

import { fireAndForget } from "@/util/util";
import { Gauge } from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import { useT } from "../i18n/i18n";
import { serverText } from "../i18n/server-text";
import { MoltenButton } from "../suite/button";
import { Callout } from "../suite/labels";
import { ciTuneNudge, ciTuneNudgeAck } from "./ci-tune-client";
import type { TuneChange } from "./ci-tune-model";

export function useTuneNudge(dir: string, stamp: string): { changes: TuneChange[]; answer: () => void } {
    const [changes, setChanges] = useState<TuneChange[]>([]);
    useEffect(() => {
        setChanges([]);
        if (!dir) {
            return;
        }
        let active = true;
        fireAndForget(async () => {
            try {
                const next = await ciTuneNudge(dir);
                if (active && next?.dir === dir) {
                    setChanges(next.changes ?? []);
                }
            } catch {
                // A line that cannot be read says nothing: the nudge is a courtesy, never an error.
            }
        });
        return () => {
            active = false;
        };
    }, [dir, stamp]);
    const answer = useCallback(() => {
        const signatures = changes.map((change) => change.signature);
        setChanges([]);
        if (signatures.length === 0) {
            return;
        }
        fireAndForget(async () => {
            try {
                await ciTuneNudgeAck(dir, signatures);
            } catch {
                // Not kept: the line comes back at the next read, which is the safe way to be wrong.
            }
        });
    }, [dir, changes]);
    return { changes, answer };
}

export type TuneNudgeLineProps = {
    changes: TuneChange[];
    onTune: () => void;
    onNotNow: () => void;
};

export function TuneNudgeLine({ changes, onTune, onNotNow }: TuneNudgeLineProps) {
    const t = useT();
    if (changes.length === 0) {
        return null;
    }
    const warn = changes.some((change) => change.warn);
    return (
        <Callout tone={warn ? "warning" : "info"} icon={Gauge} compact plain data-testid="tune-nudge">
            <span className="flex flex-wrap items-center gap-x-3 gap-y-2">
                <span className="flex min-w-0 flex-1 basis-72 flex-col gap-1">
                    {changes.map((change) => (
                        <span key={change.signature} data-testid="tune-nudge-line">
                            {serverText(change.messagetext, change.message)}
                        </span>
                    ))}
                </span>
                <span className="flex items-center gap-1.5">
                    <MoltenButton
                        variant="secondary"
                        size="sm"
                        type="button"
                        onClick={onTune}
                        className="inline-flex items-center gap-1.5"
                        data-tip={t("mc.tune.buttonTip")}
                        data-testid="tune-nudge-open"
                    >
                        <Gauge className="size-3.5 shrink-0" aria-hidden />
                        {t("mc.tune.button")}
                    </MoltenButton>
                    <MoltenButton
                        variant="ghost"
                        size="sm"
                        type="button"
                        onClick={onNotNow}
                        data-testid="tune-nudge-dismiss"
                    >
                        {t("mc.tune.notNow")}
                    </MoltenButton>
                </span>
            </span>
        </Callout>
    );
}

// The nudge as the panel shows it: its own room, so that a panel with nothing to say draws nothing at all.
export function CicdTuneNudge({ dir, stamp, onTune }: { dir: string; stamp: string; onTune: () => void }) {
    const { changes, answer } = useTuneNudge(dir, stamp);
    if (changes.length === 0) {
        return null;
    }
    return (
        <div className="df-tile-room pt-3" data-testid="tune-nudge-room">
            <TuneNudgeLine
                changes={changes}
                onTune={() => {
                    answer();
                    onTune();
                }}
                onNotNow={answer}
            />
        </div>
    );
}
