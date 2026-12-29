// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// Hand it to the agent, on the notification of a carry that conflicts (FR-REL-008 AC3, #2912): the fix of a pull request
// merged into the frozen milestone's release line conflicts with the trunk, MoltenTerm opened nothing, and the developer's
// click starts the project's coding agent in its own copy of the trunk (pkg/molten/review/carry_resolve.go). The agent
// works out of sight; MoltenTerm tells the developer what it did.

import { atoms } from "@/app/store/global";
import { globalStore } from "@/app/store/jotaiStore";
import { t } from "../i18n/i18n";
import { serverText } from "../i18n/server-text";
import { NotificationGestureResult } from "../notifications-store";
import { askCarryResolve, ReviewRestartResult } from "../review/review-client";

// must match CarryGesture in pkg/molten/linewatch/linewatch.go
export const CarryGesture = "release:carry";

function text(args: Record<string, any>, name: string): string {
    return typeof args?.[name] === "string" ? args[name] : "";
}

function whole(args: Record<string, any>, name: string): number {
    return typeof args?.[name] === "number" ? args[name] : 0;
}

function strings(args: Record<string, any>, name: string): string[] {
    const list = args?.[name];
    return Array.isArray(list) ? list.filter((item) => typeof item === "string") : [];
}

export function carryOutcome(result: ReviewRestartResult): NotificationGestureResult {
    if (result?.status === "started") {
        return { ok: true, resolve: true };
    }
    const message = serverText(result?.messagetext, result?.message ?? "");
    return { ok: false, error: t("reviews.carry.failed", { message }) };
}

export async function carryGesture(args: Record<string, any>): Promise<NotificationGestureResult> {
    const dir = text(args, "dir");
    const pr = whole(args, "pr");
    const commits = strings(args, "commits");
    const workspaceid = globalStore.get(atoms.workspace)?.oid || text(args, "workspaceid");
    if (!dir || pr <= 0 || commits.length === 0 || !workspaceid) {
        return { ok: false, error: t("reviews.carry.gone") };
    }
    const result = await askCarryResolve({
        dir,
        ticket: whole(args, "ticket") || undefined,
        pr,
        from: text(args, "from"),
        to: text(args, "to"),
        branch: text(args, "branch"),
        title: text(args, "title") || undefined,
        prtitle: text(args, "prtitle") || undefined,
        source: text(args, "source") || undefined,
        commits,
        mainline: whole(args, "mainline") || undefined,
        files: strings(args, "files"),
        mode: "background",
        workspaceid,
        tabname: t("reviews.carry.tab", { pr }),
    });
    return carryOutcome(result);
}
