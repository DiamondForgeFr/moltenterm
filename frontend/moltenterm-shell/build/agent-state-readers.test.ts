// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// A component reads a slice of the agents' map, never the whole of it (#2842): every agent event makes a new map, so a
// component that reads it renders for every event of every agent, whichever it shows. The slices are in
// agent-state-reads.ts (one agent, one workspace's agents, a count, a read by block). The guard reads the sources:
// `useAtomValue(AgentStates.getInstance().dataAtom)` fails outside the allow-list, which gives each exception its reason.

import { readdirSync, readFileSync } from "fs";
import { join, relative, resolve } from "path";
import { describe, expect, it } from "vitest";

const Root = resolve(__dirname, "../../..");
const Shell = join(Root, "frontend/moltenterm-shell");

const WholeMapRead = /useAtomValue\(\s*AgentStates\.getInstance\(\)\.dataAtom/g;

// file → how many whole-map reads it keeps, and why.
export const WholeMapAllowed: Record<string, { reads: number; why: string }> = {
    "frontend/moltenterm-shell/sidebar/top-field-open.tsx": {
        reads: 1,
        why: "the search field lists every agent, and is mounted only while it is open",
    },
    "frontend/moltenterm-shell/settings/settings-integration-runs.tsx": {
        reads: 1,
        why: "the settings row lists the integration run of every agent, and shows only while the settings are open",
    },
    "frontend/moltenterm-shell/companion/companion-work.tsx": {
        reads: 1,
        why: "the holds of the project's other agents reach classifyTickets as a map, whose reads are not by block alone",
    },
    "frontend/moltenterm-shell/reviews/reviews-workspace.tsx": {
        reads: 1,
        why: "makeCardContext keeps the map in the card context, which the cards read after it is built (CardContext.states)",
    },
    "frontend/moltenterm-shell/reviews/reviews-agent-bar.tsx": {
        reads: 1,
        why: "useCardContext: the same card context",
    },
};

function sources(dir: string): string[] {
    return readdirSync(dir, { recursive: true, withFileTypes: true })
        .filter((entry) => entry.isFile() && /\.(ts|tsx)$/.test(entry.name) && !/\.test\.tsx?$/.test(entry.name))
        .map((entry) => join(entry.parentPath, entry.name));
}

// Scanned while the file is collected: a loaded machine stretches a whole-tree read past a test's own timeout.
const Reads: Record<string, number> = {};
for (const file of sources(Shell)) {
    const count = (readFileSync(file, "utf8").match(WholeMapRead) ?? []).length;
    if (count > 0) {
        Reads[relative(Root, file)] = count;
    }
}

describe("components read a slice of the agents' map (#2842)", () => {
    it("reads the whole map only where the allow-list says why", () => {
        const unlisted = Object.keys(Reads).filter((file) => WholeMapAllowed[file] == null);
        expect(unlisted, "read a slice of agent-state-reads.ts, or list the file with its reason").toEqual([]);
    });

    it("lists only the files that still read the whole map, as many times as they do", () => {
        const stale = Object.entries(WholeMapAllowed)
            .filter(([file, entry]) => (Reads[file] ?? 0) !== entry.reads)
            .map(([file]) => file);
        expect(stale, "the file no longer reads the whole map as listed: update the allow-list").toEqual([]);
    });
});
