// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// #2949: a PR the queue rebased waits for its checks; the wait names those its head does not show yet and the head, the
// local CI's first, since nothing on GitHub runs them.

import { beforeEach, describe, expect, it } from "vitest";
import { I18nModel } from "../i18n/i18n";
import { wordPhrase } from "../i18n/phrase";
import { batchStatePhrase } from "./reviews-batch-agent";
import { BatchItem, batchMissingChecks, batchReasonText, BatchRun, batchStepText } from "./reviews-batch-model";

const Head = "3f9a2c1".padEnd(40, "0");

function item(extra: Partial<BatchItem> = {}): BatchItem {
    return {
        number: 3,
        headref: "feature/3-x",
        headoid: "a".repeat(40),
        title: "PR 3",
        state: "waitingchecks",
        rebases: 1,
        head: Head,
        ...extra,
    };
}

function run(it: BatchItem): BatchRun {
    return {
        id: "r1",
        dir: "/p",
        repo: "a/b",
        base: "develop",
        state: "running",
        current: 0,
        items: [it],
        ciruns: 1,
        agentname: "Bruno",
        startedat: 1,
    };
}

describe("the queue's wait names what it waits for", () => {
    beforeEach(() => {
        I18nModel.getInstance().setLanguageSetting("en");
    });

    it("names the local CI checks missing on the rebased head", () => {
        const it2 = item({ missing: ["ci", "local-check", "local-unit"] });
        expect(batchStepText(run(it2), it2)).toBe("Local CI missing on 3f9a2c1: local-check, local-unit");
        expect(wordPhrase(batchStatePhrase(run(it2), it2, "Bruno"))).toBe(
            "Local CI missing on 3f9a2c1 (local-check, local-unit), waits for it before its merge"
        );
    });

    it("names the other checks missing when the local CI's are there", () => {
        const it2 = item({ missing: ["gate"] });
        expect(batchStepText(run(it2), it2)).toBe("Waiting for gate on 3f9a2c1");
        expect(wordPhrase(batchStatePhrase(run(it2), it2, ""))).toBe("Waits for gate on 3f9a2c1 before its merge");
    });

    it("keeps the plain wait while nothing is missing, only running", () => {
        const it2 = item();
        expect(batchMissingChecks(it2).key).toBeUndefined();
        expect(batchStepText(run(it2), it2)).toBe("Waiting for its checks on the rebased head");
        expect(wordPhrase(batchStatePhrase(run(it2), it2, "Bruno"))).toBe("Rebased by Bruno, waits for its checks");
    });

    it("says which local statuses never came when it stops on them", () => {
        const it2 = item({ state: "stopped", reason: "localci", names: ["local-check"] });
        expect(batchReasonText(it2, "develop")).toBe("The local CI did not post local-check on the rebased head");
    });

    it("words it in French", () => {
        I18nModel.getInstance().setLanguageSetting("fr");
        const it2 = item({ missing: ["local-check"] });
        expect(batchStepText(run(it2), it2)).toBe("CI locale manquante sur 3f9a2c1 : local-check");
    });
});
