// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// What the file panel tells when a run of Move to trash or Delete ended after the panel was closed (FR-FILE-006): no view
// is left to show the report, so the app's own notice says how many entries went through and how many did not. A warning
// toast stays until it is dismissed, so a developer who was elsewhere still finds it.

import { t, tCount } from "../i18n/i18n";
import type { ToastInput } from "../toast-model";
import { showToast } from "../toast-store";
import type { BulkReport } from "./bulk";
import { closedNotice, type RemovePlan } from "./file-remove";
import { closedNotice as closedTransferNotice, type TransferPlan, type TransferReport } from "./file-transfer";
import type { SelectionEntry } from "./selection";

const Say = { t, tc: tCount };

// The same for a copy, a move or a drop (FR-FILE-006 AC-8, AC-9): nothing when every entry went through.
export function tellClosedTransfer(
    plan: TransferPlan,
    report: TransferReport,
    show: (input: ToastInput) => unknown = showToast
) {
    const notice = closedTransferNotice(plan, report, Say);
    if (notice == null) {
        return;
    }
    show({
        kind: "warning",
        title: notice.title,
        message: notice.message,
        text: () => closedTransferNotice(plan, report, Say) ?? notice,
    });
}

export function tellClosedRun(
    plan: RemovePlan,
    report: BulkReport<SelectionEntry>,
    show: (input: ToastInput) => unknown = showToast
) {
    const notice = closedNotice(plan, report, Say);
    if (notice == null) {
        return;
    }
    show({
        kind: "warning",
        title: notice.title,
        message: notice.message,
        // The words follow a language switch while the toast waits.
        text: () => closedNotice(plan, report, Say) ?? notice,
    });
}
