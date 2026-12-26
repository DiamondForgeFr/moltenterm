// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// What the panel shows of copy, cut, paste and drag (FR-FILE-006 AC-8, AC-9, AC-11, AC-12, TC-FILE-008): the two questions
// over the listing, the line of a run, the report and the hint of a drag, rendered to markup. No clock, no files.

import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { makeBulkCancel } from "./bulk";
import {
    checkData,
    planTransfer,
    readCheck,
    runTransfer,
    type CheckedTransfer,
    type TransferMode,
    type TransferPlan,
} from "./file-transfer";
import {
    FileTransferClash,
    FileTransferHint,
    FileTransferLine,
    FileTransferOutside,
    FileTransferOverlay,
    FileTransferReportView,
    NoTransferRows,
} from "./file-transfer-views";
import type { SelectionEntry } from "./selection";
import { Archive, Demo, file, folder, makeEngine, type EngineScript } from "./transfer-test-kit";
import { IdleTransfer } from "./use-file-transfer";

const noop = () => {};

async function checkedFor(
    mode: TransferMode,
    entries: SelectionEntry[],
    script: EngineScript = {},
    scope: { name: string; level: string } | null = { name: "demo", level: "project" }
): Promise<{ plan: TransferPlan; checked: CheckedTransfer; engine: ReturnType<typeof makeEngine> }> {
    const plan = planTransfer({
        mode,
        source: { conn: "", dir: Demo, entries, panel: "source", refresh: noop },
        dest: { conn: "", folder: Archive, panel: "dest", refresh: noop, bound: "~/work/demo", scope },
    });
    const engine = makeEngine(script);
    return { plan, checked: readCheck(plan, await engine.check(checkData(plan))), engine };
}

// The ids a dialog is described by, in reading order.
function describedBy(html: string): string[] {
    const attribute = html.match(/aria-describedby="([^"]*)"/);
    return attribute == null || attribute[1] === "" ? [] : attribute[1].split(" ");
}

describe("the outside the project question", () => {
    async function outside(mode: TransferMode = "copy") {
        const { checked } = await checkedFor(mode, [file("a.md"), file("b.md")], { outside: true });
        return renderToStaticMarkup(<FileTransferOutside checked={checked} onStay={noop} onGo={noop} />);
    }

    it("is an alert dialog over the listing, named by its title and described by what it says and by the note", async () => {
        const html = await outside();
        expect(html).toContain('role="alertdialog"');
        expect(html).toContain('aria-modal="false"');
        expect(html).not.toContain('aria-modal="true"');
        expect(html).toContain("df-pane-overlay");
        expect(html).toContain('data-tone="dim"');
        expect(html).toMatch(/aria-labelledby="([^"]+)"/);
        const ids = describedBy(html);
        expect(ids).toHaveLength(2);
        for (const id of ids) {
            expect(html.split(`id="${id}"`).length - 1, id).toBe(1);
        }
    });

    it("names what goes, where, and how far out of the bound, before anything is written", async () => {
        const html = await outside();
        expect(html).toContain("Copy outside the project?");
        expect(html).toContain("2 files would be copied to ~/work/archive, outside the project demo.");
        expect(html).toContain("Nothing is written before you answer.");
        expect(html).toContain('data-mode="copy"');
        const move = await outside("move");
        expect(move).toContain("Move outside the project?");
        expect(move).toContain("2 files would be moved to ~/work/archive");
        expect(move).toContain('data-mode="move"');
    });

    it("puts Stay first, as the suite's secondary button, and the way out after it, as its primary one", async () => {
        const html = await outside();
        const stay = html.indexOf('data-testid="file-transfer-stay"');
        const go = html.indexOf('data-testid="file-transfer-go"');
        expect(stay).toBeGreaterThan(0);
        expect(go).toBeGreaterThan(stay);
        expect(html).toMatch(/class="[^"]*molten-btn-secondary[^"]*"[^>]*data-testid="file-transfer-stay"/);
        expect(html).toMatch(/class="molten-btn molten-btn-md"[^>]*data-testid="file-transfer-go"/);
        expect(html).toContain(">Stay<");
        expect(html).toContain("Copy outside the project<");
        expect(html).not.toContain("autofocus");
    });

    it("names the workspace's and the context's folder when that is the bound", async () => {
        for (const [level, words] of [
            ["workspace", "Copy outside the workspace folder?"],
            ["context", "Copy outside the context folder?"],
        ] as const) {
            const { checked } = await checkedFor("copy", [file("a.md")], { outside: true }, { name: "demo", level });
            const html = renderToStaticMarkup(<FileTransferOutside checked={checked} onStay={noop} onGo={noop} />);
            expect(html, level).toContain(words);
        }
    });
});

describe("the name clash question", () => {
    async function clash(script: EngineScript = {}, mode: TransferMode = "copy") {
        const { checked } = await checkedFor(mode, [file("a.md"), folder("drafts")], {
            folders: ["drafts"],
            taken: ["a.md", "drafts"],
            ...script,
        });
        return renderToStaticMarkup(<FileTransferClash checked={checked} onCancel={noop} onChoose={noop} />);
    }

    it("is an alert dialog over the listing that says which names are taken, and what Keep both would add", async () => {
        const html = await clash();
        expect(html).toContain('role="alertdialog"');
        expect(html).toContain('aria-modal="false"');
        expect(html).toContain("2 items already exist in archive");
        expect(html).toContain("a.md, drafts. Your choice applies to the whole copy.");
        expect(html).toContain("Keep both adds a number: a (2).md");
        expect(html).toContain('data-testid="file-transfer-notes"');
        for (const id of describedBy(html)) {
            expect(html.split(`id="${id}"`).length - 1, id).toBe(1);
        }
    });

    it("offers Cancel first, then Skip, Keep both and Replace, as the one destructive choice", async () => {
        const html = await clash();
        const order = ["cancel", "skip", "keepboth", "replace"].map((name) =>
            html.indexOf(`data-testid="file-transfer-${name}"`)
        );
        expect(order.every((at) => at > 0)).toBe(true);
        expect(order).toEqual([...order].sort((a, b) => a - b));
        expect(html).toMatch(/class="[^"]*molten-btn-secondary[^"]*"[^>]*data-testid="file-transfer-cancel"/);
        expect(html).toMatch(/class="[^"]*molten-btn-secondary[^"]*"[^>]*data-testid="file-transfer-keepboth"/);
        expect(html).toMatch(/class="[^"]*molten-btn-destructive[^"]*"[^>]*data-testid="file-transfer-replace"/);
        expect(html).not.toMatch(/class="[^"]*molten-btn-destructive[^"]*"[^>]*data-testid="file-transfer-keepboth"/);
        expect(html).not.toContain("autofocus");
    });

    it("says what Replace does to a folder, and leaves Replace out when it cannot settle any name", async () => {
        const merging = await clash({ checks: { drafts: { replacemerges: true } } });
        expect(merging).toContain("Replace merges 1 folder into the one already there: what is only there stays.");
        const none = await clash({
            checks: { "a.md": { replacecode: "typemismatch" }, drafts: { replacecode: "holdssource" } },
        });
        expect(none).not.toContain('data-testid="file-transfer-replace"');
        expect(none).toContain("Replace cannot be used for 2 of them");
        expect(none).toContain('data-testid="file-transfer-keepboth"');
    });

    it("says the question is about a whole move, for a move", async () => {
        expect(await clash({}, "move")).toContain("Your choice applies to the whole move.");
    });

    it("shows a hostile name as the replacement character", async () => {
        const hostile = file("a\u202e.md");
        const { checked } = await checkedFor("copy", [hostile], { taken: ["a\u202e.md"] });
        const html = renderToStaticMarkup(<FileTransferClash checked={checked} onCancel={noop} onChoose={noop} />);
        expect(html).toContain("a\ufffd.md");
        expect(html).not.toContain("\u202e");
    });

    it("draws no colour of its own", async () => {
        const html = await clash({ checks: { drafts: { replacemerges: true } } });
        expect(html).not.toMatch(/#[0-9a-f]{3,8}\b|rgba?\(|hsla?\(|bg-(white|black)|text-(white|black)|font-\[/i);
    });
});

describe("the line of a run", () => {
    async function line(
        props: Partial<React.ComponentProps<typeof FileTransferLine>> = {},
        mode: TransferMode = "move"
    ) {
        const { plan } = await checkedFor(mode, [file("a.md"), file("b.md")]);
        return renderToStaticMarkup(
            <FileTransferLine plan={plan} index={0} total={2} stopping={false} onStop={noop} {...props} />
        );
    }

    it("takes the bar's place, says where it stands in plain words, and has a Stop", async () => {
        const html = await line();
        expect(html).toContain('role="status"');
        expect(html).toContain('aria-label="Moving"');
        expect(html).toContain("mt-selbar");
        expect(html).toContain("Moving 1 of 2 to archive");
        expect(html).toContain('data-testid="file-transfer-stop"');
        expect(html).toContain(">Stop<");
        expect(html).toContain('data-tip="Stops after the item in progress. What was moved stays moved."');
        expect(html).toContain("df-domino-loader");
    });

    it("keeps the counting out of what assistive technology reads", async () => {
        expect(await line()).toMatch(/aria-hidden="true"[^>]*data-testid="file-transfer-progress"/);
    });

    it("says Copying for a copy", async () => {
        const html = await line({}, "copy");
        expect(html).toContain("Copying 1 of 2 to archive");
        expect(html).toContain('aria-label="Copying"');
        expect(html).toContain("What was copied stays copied.");
    });

    it("says it is stopping and gives Stop no second press", async () => {
        const html = await line({ stopping: true });
        expect(html).toContain("Stopping after the item in progress");
        expect(html).toMatch(/<button[^>]*disabled=""[^>]*data-testid="file-transfer-stop"/);
    });

    it("never counts past the total", async () => {
        expect(await line({ index: 40, total: 2 })).toContain("Moving 2 of 2");
    });
});

describe("the report", () => {
    async function reported(failing: string[]) {
        const { plan, checked, engine } = await checkedFor("move", [file("a.md"), file("b.md"), folder("drafts")], {
            folders: ["drafts"],
            answers: Object.fromEntries(failing.map((name) => [name, { status: "error", code: "permission" }])),
        });
        const report = await runTransfer(
            checked,
            { choice: null, outsideApproved: false },
            { check: engine.check, transfer: engine.transfer, cancel: engine.cancel },
            { cancel: makeBulkCancel() }
        );
        return { plan, report };
    }

    it("names the entries that did not go with their reason, and offers the list and OK", async () => {
        const { plan, report } = await reported(["b.md", "drafts"]);
        const html = renderToStaticMarkup(
            <FileTransferReportView plan={plan} report={report} onClose={noop} onCopy={() => true} />
        );
        expect(html).toContain('role="alertdialog"');
        expect(html).toContain('aria-modal="false"');
        expect(html).toContain("1 moved, 2 not moved");
        expect(html).toContain("The others went through.");
        expect(html).toContain(">b.md<");
        expect(html).toContain(">drafts<");
        expect(html.match(/Permission denied/g)).toHaveLength(2);
        expect(html).toContain("Copy the list");
        expect(html).toContain('data-testid="file-remove-ok"');
    });
});

describe("what stands over the listing", () => {
    it("draws the question the state holds, the report when it holds one, and nothing else", async () => {
        const outside = await checkedFor("copy", [file("a.md")], { outside: true });
        const clash = await checkedFor("copy", [file("a.md")], { taken: ["a.md"] });
        const render = (state: React.ComponentProps<typeof FileTransferOverlay>["state"]) =>
            renderToStaticMarkup(
                <FileTransferOverlay
                    state={state}
                    onStay={noop}
                    onGo={noop}
                    onCancelClash={noop}
                    onChoose={noop}
                    onClose={noop}
                />
            );
        expect(
            render({ phase: "asking", step: "outside", checked: outside.checked, outsideApproved: false })
        ).toContain('data-testid="file-transfer-outside"');
        expect(render({ phase: "asking", step: "clash", checked: clash.checked, outsideApproved: false })).toContain(
            'data-testid="file-transfer-clash"'
        );
        expect(render(IdleTransfer)).toBe("");
        expect(render({ phase: "checking" })).toBe("");
        expect(render({ phase: "running", plan: clash.plan, index: 0, total: 1, stopping: false })).toBe("");
    });
});

describe("the hint of a drag", () => {
    it("says what the drop will do, and how to do the other, in a status line that takes no pointer", () => {
        const html = renderToStaticMarkup(
            <FileTransferHint action="Move 2 files to archive" other="hold ⌥ to copy" copy={false} />
        );
        expect(html).toContain('role="status"');
        expect(html).toContain("pointer-events-none");
        expect(html).toContain("Move 2 files to archive");
        expect(html).toContain("· hold ⌥ to copy");
        expect(html).not.toContain("data-blocked");
    });

    it("says why a drop will do nothing, and marks the hint as a remark", () => {
        const html = renderToStaticMarkup(
            <FileTransferHint action="These are in this folder already" copy={false} blocked />
        );
        expect(html).toContain("These are in this folder already");
        expect(html).toContain("data-blocked");
        expect(html).not.toContain("file-transfer-hint-other");
    });

    it("draws no colour of its own", () => {
        const html = renderToStaticMarkup(<FileTransferHint action="Copy 2 files to archive" copy />);
        expect(html).not.toMatch(/#[0-9a-f]{3,8}\b|rgba?\(|hsla?\(|bg-(white|black)|text-(white|black)|font-\[/i);
    });
});

describe("what the rows take from the panel", () => {
    it("is nothing dimmed and no folder picked out by default", () => {
        expect(NoTransferRows.cut.size).toBe(0);
        expect(NoTransferRows.dropPath).toBeNull();
    });
});
