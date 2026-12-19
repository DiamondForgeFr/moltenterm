// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// What the Project panel offers on a fix of the release line that waits for the developer (FR-REL-010): a carry to the
// trunk that conflicts goes to the project's coding agent, as its notification does (FR-REL-008, reviews/carry-gesture.ts),
// and a ticket of the frozen milestone that only reached the trunk is carried to the line, by the same engine as
// `molten release carry --ticket N --to line`. Each button tells its failure beside it, and never starts twice.

import { fireAndForget } from "@/util/util";
import { Bot, GitMerge } from "lucide-react";
import { useState } from "react";
import { useT } from "../i18n/i18n";
import { serverErrorText } from "../i18n/server-text";
import { carryGesture } from "../reviews/carry-gesture";
import { MoltenButton } from "../suite/button";
import { missionCarryToLine } from "./mission-client";
import type { LineConflict } from "./release-line-facts";

type Gesture = "idle" | "busy" | "done";

export function HandToAgentButton({
    dir,
    line,
    trunk,
    fix,
}: {
    dir: string;
    line: string;
    trunk: string;
    fix: { ticket?: number; title: string; pr?: number; conflict?: LineConflict };
}) {
    const t = useT();
    const [state, setState] = useState<Gesture>("idle");
    const [error, setError] = useState("");
    const conflict = fix.conflict;
    if (conflict == null || !fix.pr) {
        return null;
    }
    const hand = () =>
        fireAndForget(async () => {
            setState("busy");
            setError("");
            const result = await carryGesture({
                dir,
                ticket: fix.ticket,
                pr: fix.pr,
                from: line,
                to: trunk,
                branch: conflict.branch,
                title: fix.title,
                prtitle: conflict.prtitle,
                source: conflict.source,
                commits: conflict.commits,
                mainline: conflict.mainline,
                files: conflict.files,
            });
            if (result.ok) {
                setState("done");
                return;
            }
            setState("idle");
            setError(result.error ?? "");
        });
    return (
        <span className="flex flex-col items-start gap-1">
            <MoltenButton
                variant="secondary"
                size="sm"
                type="button"
                disabled={state !== "idle"}
                aria-busy={state === "busy"}
                onClick={hand}
                className="flex items-center gap-1.5"
                data-tip={t("project.rc.handTip", { trunk })}
                data-testid="rc-hand-to-agent"
            >
                <Bot className="size-3" aria-hidden />
                {state === "done" ? t("project.rc.handed") : t("project.rc.hand")}
            </MoltenButton>
            {error ? (
                <span className="text-11 text-danger" data-testid="rc-hand-error">
                    {error}
                </span>
            ) : null}
        </span>
    );
}

export function CarryToLineButton({ dir, ticket }: { dir: string; ticket: number }) {
    const t = useT();
    const [state, setState] = useState<Gesture>("idle");
    const [error, setError] = useState("");
    const carry = () =>
        fireAndForget(async () => {
            setState("busy");
            setError("");
            try {
                await missionCarryToLine(dir, ticket);
                setState("done");
            } catch (e) {
                setState("idle");
                setError(serverErrorText(e));
            }
        });
    return (
        <span className="flex flex-col items-start gap-1">
            <MoltenButton
                variant="secondary"
                size="sm"
                type="button"
                disabled={state !== "idle"}
                aria-busy={state === "busy"}
                onClick={carry}
                className="flex items-center gap-1.5"
                data-tip={t("project.rc.carryTip")}
                data-testid="rc-carry-to-line"
            >
                <GitMerge className="size-3" aria-hidden />
                {t("project.rc.carry")}
            </MoltenButton>
            {error ? (
                <span className="text-11 text-danger" data-testid="rc-carry-error">
                    {error}
                </span>
            ) : null}
        </span>
    );
}
