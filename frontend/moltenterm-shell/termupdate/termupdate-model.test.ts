// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

import { describe, expect, it } from "vitest";
import { termUpdateEntries } from "../palette/palette-sources";
import {
    applyOutdated,
    EmptyOutdated,
    OutdatedData,
    outdatedOfBlock,
    outdatedTitle,
    previousLoginBlockIds,
    restartDialogSubtitle,
    updatableWithoutAsking,
    updateAllDetail,
    updateAllSummary,
    updateProposalLabel,
} from "./termupdate-model";

const shell = { blockid: "b1", reason: "nogeneration" as const, generation: 0, current: 1 };
const withAgent = { ...shell, blockid: "b2", agent: "claude", agentname: "Claude Code" };

describe("outdated terminals", () => {
    it("keeps the newest list", () => {
        const v2: OutdatedData = { terminals: [shell], version: 2 };
        const v1: OutdatedData = { terminals: [], version: 1 };
        expect(applyOutdated(EmptyOutdated, v2)).toEqual(v2);
        expect(applyOutdated(v2, v1)).toBe(v2);
        expect(outdatedOfBlock(v2, "b1")).toEqual(shell);
        expect(outdatedOfBlock(v2, "b9")).toBeNull();
    });

    it("explains why on hover", () => {
        expect(outdatedTitle(withAgent)).toContain(
            "Started before the update: Claude Code runs without MoltenTerm's browser and hooks."
        );
        expect(outdatedTitle(withAgent)).toContain("same conversation");
        expect(outdatedTitle(shell)).toContain("older MoltenTerm");
        expect(outdatedTitle(shell)).toContain("scrollback stays");
        expect(outdatedTitle(null)).toBe("");
    });

    it("says a terminal from an earlier login lost the network (#1194)", () => {
        const lost = { ...shell, blockid: "b3", reason: "previouslogin" as const };
        const lostAgent = { ...withAgent, blockid: "b4", reason: "previouslogin" as const };
        expect(outdatedTitle(lost)).toContain("can no longer reach the network");
        expect(outdatedTitle(lostAgent)).toContain("Claude Code can no longer reach the network");
        expect(outdatedTitle(lostAgent)).toContain("same conversation");
        expect(updateProposalLabel(lost)).toBe("Restart terminal (no network)");
        expect(updateProposalLabel(shell)).toBe("Update terminal");
        expect(restartDialogSubtitle("previouslogin")).toContain("can no longer reach the network");
        expect(restartDialogSubtitle("nogeneration")).toContain("before MoltenTerm's update");
        const ids = previousLoginBlockIds({ terminals: [shell, lost, lostAgent], version: 1 });
        expect([...ids].sort()).toEqual(["b3", "b4"]);
        expect(previousLoginBlockIds(null).size).toBe(0);
    });

    it("says an agent started before an update in words of its own (#3240)", () => {
        const older = { ...withAgent, reason: "agentbeforeupdate" as const, generation: 1 };
        expect(outdatedTitle(older)).toContain(
            "Started before the update: Claude Code misses what MoltenTerm now gives"
        );
        expect(outdatedTitle(older)).toContain("same conversation");
        expect(outdatedTitle(older)).not.toContain("browser");
        expect(restartDialogSubtitle("agentbeforeupdate")).toContain("before MoltenTerm's update");
        expect(restartDialogSubtitle("agentbeforeupdate")).not.toContain("browser");
        expect(updateProposalLabel(older)).toBe("Update terminal");
    });

    it("leaves terminals running an agent to their own confirmation", () => {
        expect(updatableWithoutAsking({ terminals: [shell, withAgent], version: 1 })).toEqual([shell]);
    });

    it("summarises what the palette did", () => {
        expect(updateAllSummary([{ blockid: "b1", outcome: { status: "updated", message: "" } }])).toEqual({
            title: "1 terminal updated",
            message: "",
            kind: "success",
        });
        const mixed = updateAllSummary([
            { blockid: "b1", outcome: { status: "updated", message: "" } },
            { blockid: "b2", outcome: { status: "busy", message: "Finish or stop sleep first." } },
        ]);
        expect(mixed.kind).toBe("warning");
        expect(mixed.message).toBe("1 terminal was left as it is: Finish or stop sleep first.");
        const agents = updateAllSummary([
            { blockid: "b1", outcome: { status: "needconfirm", message: "Claude Code runs in one of them." } },
            { blockid: "b2", outcome: { status: "needconfirm", message: "Claude Code runs in one of them." } },
            { blockid: "b3", outcome: { status: "uptodate", message: "" } },
        ]);
        expect(agents.message).toBe("2 terminals were left as they are: Claude Code runs in one of them.");
    });

    it("offers the palette entry only when some terminal is outdated", () => {
        expect(termUpdateEntries(0)).toEqual([]);
        const [entry] = termUpdateEntries(2);
        expect(entry).toMatchObject({ label: "Update outdated terminals", run: { kind: "updateterminals" } });
        expect(entry.detail).toBe(updateAllDetail(2));
        expect(updateAllDetail(1)).toBe("1 terminal started before MoltenTerm's update");
    });
});
