// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// What the panel shows of Move to trash and Delete permanently (FR-FILE-006 AC-6, AC-7, AC-11, TC-FILE-006): the question,
// the line of a long run, and the report, rendered to markup, and the keys of a focused dialog. No clock, no files.

import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { t, tCount } from "../i18n/i18n";
import { makeBulkCancel } from "./bulk";
import { planRemoval, reportText, runRemoval } from "./file-remove";
import {
    dialogKeyDown,
    FileRemoveLine,
    FileRemoveOverlay,
    FileRemoveQuestion,
    FileRemoveReport,
    keepDialogKeys,
    LineDelayMs,
} from "./file-remove-views";
import type { SelectionEntry } from "./selection";
import type { RemovalState } from "./use-file-remove";

const file = (name: string): SelectionEntry => ({ path: `/work/demo/${name}`, name, isDir: false });
const folder = (name: string): SelectionEntry => ({ path: `/work/demo/${name}`, name, isDir: true });
const noop = () => {};

function question(conn: string, entries: SelectionEntry[]): string {
    return renderToStaticMarkup(
        <FileRemoveQuestion plan={planRemoval(conn, entries)} onCancel={noop} onConfirm={noop} />
    );
}

describe("the question", () => {
    it("is an alert dialog named by its title and described by its body, over the listing", () => {
        const html = question("", [file("a.md"), file("b.md"), folder("drafts")]);
        expect(html).toContain('role="alertdialog"');
        expect(html).toMatch(/aria-labelledby="([^"]+)"[^>]*aria-describedby="([^"]+)"/);
        const [, titleId, bodyId] = html.match(/aria-labelledby="([^"]+)"[^>]*aria-describedby="([^"]+)"/);
        expect(html).toContain(`id="${titleId}"`);
        expect(html).toContain(`id="${bodyId}"`);
        expect(html).toContain("df-pane-overlay");
        expect(html).toContain('data-tone="dim"');
        expect(html).toContain("Move 3 items to the trash?");
        expect(html).toContain("2 files and 1 folder: a.md, b.md, drafts.");
        expect(html).toContain("You can restore them from the trash of this computer.");
    });

    it("puts Cancel first, as the suite's secondary button, and the confirmation after it, as its destructive one", () => {
        const html = question("", [file("a.md"), file("b.md")]);
        const cancel = html.indexOf('data-testid="file-remove-cancel"');
        const confirm = html.indexOf('data-testid="file-remove-confirm"');
        expect(cancel).toBeGreaterThan(0);
        expect(confirm).toBeGreaterThan(cancel);
        expect(html).toMatch(/class="[^"]*molten-btn-secondary[^"]*"[^>]*data-testid="file-remove-cancel"/);
        expect(html).toMatch(/class="[^"]*molten-btn-destructive[^"]*"[^>]*data-testid="file-remove-confirm"/);
        expect(html).not.toContain("molten-btn-wave");
        expect(html).toContain(">Cancel<");
        expect(html).toContain("Move to trash<");
        expect(html).not.toContain("autofocus");
    });

    it("on a connection says it cannot be undone, in a flat callout, and offers Delete permanently", () => {
        const html = question("dev-box", [file("a.md")]);
        expect(html).toContain("Delete 1 file permanently?");
        expect(html).toContain('data-testid="file-remove-callout"');
        expect(html).toContain("dev-box has no trash: this cannot be undone.");
        // The card is the suite's (.df-popover), the framed surface by which labels.css draws the callout as a flat row with
        // a rail instead of a box in a box.
        expect(html).toContain('data-elevation="dialog"');
        expect(html.indexOf("df-popover")).toBeGreaterThan(-1);
        expect(html.indexOf("df-popover")).toBeLessThan(html.indexOf("df-callout"));
        expect(html).toContain("Delete permanently<");
        expect(html).not.toContain("restore");
        expect(html).toContain('data-mode="delete"');
    });

    it("is named for what it is on this computer", () => {
        const html = question("", [file("a.md"), file("b.md")]);
        expect(html).toContain('data-mode="trash"');
        expect(html).not.toContain("file-remove-callout");
    });

    it("draws no colour of its own", () => {
        const html = question("dev-box", [file("a.md"), folder("drafts")]);
        expect(html).not.toMatch(/#[0-9a-f]{3,8}\b|rgba?\(|hsla?\(|bg-(white|black)|text-(white|black)|font-\[/i);
    });
});

describe("the line of a run", () => {
    function line(props: Partial<React.ComponentProps<typeof FileRemoveLine>> = {}): string {
        return renderToStaticMarkup(
            <FileRemoveLine mode="trash" index={2} total={12} stopping={false} onStop={noop} {...props} />
        );
    }

    it("takes the bar's place, says where it stands in plain words, and has a Stop", () => {
        const html = line();
        expect(html).toContain('role="status"');
        expect(html).toContain('aria-label="Moving to the trash"');
        expect(html).toContain("mt-selbar");
        expect(html).toContain("Moving 3 of 12 to the trash");
        expect(html).toContain('data-testid="file-remove-stop"');
        expect(html).toContain(">Stop<");
        expect(html).toContain('data-tip="Stops after the item in progress. What was moved stays moved."');
    });

    it("keeps the counting out of what assistive technology reads", () => {
        expect(line()).toMatch(/aria-hidden="true"[^>]*data-testid="file-remove-progress"/);
    });

    it("says Deleting for a connection", () => {
        const html = line({ mode: "delete", index: 0, total: 3 });
        expect(html).toContain("Deleting 1 of 3");
        expect(html).toContain('aria-label="Deleting"');
        expect(html).toContain("What was deleted stays deleted.");
    });

    it("says it is stopping and gives Stop no second press", () => {
        const html = line({ stopping: true });
        expect(html).toContain("Stopping after the item in progress");
        expect(html).toMatch(/<button[^>]*disabled=""[^>]*data-testid="file-remove-stop"/);
    });

    it("shows the domino loader, the app's one wait", () => {
        expect(line()).toContain("df-domino-loader");
    });

    it("never counts past the total", () => {
        expect(line({ index: 40, total: 12 })).toContain("Moving 12 of 12");
    });

    it("waits a moment before showing, so a single quick entry does not flash", () => {
        expect(LineDelayMs).toBeGreaterThan(0);
    });
});

describe("the report", () => {
    async function text(conn: string, failing: string[]) {
        const plan = planRemoval(conn, [file("a.md"), file("b.md"), folder("drafts"), file("d.md")]);
        const report = await runRemoval(
            plan,
            {
                trash: async (path) => (failing.some((name) => path.endsWith(name)) ? "denied" : "trashed"),
                deleteOnConnection: async (entry) => {
                    if (failing.some((name) => entry.path.endsWith(name))) {
                        throw new Error("permission denied");
                    }
                },
                refresh: noop,
            },
            { cancel: makeBulkCancel() }
        );
        return reportText(plan, report, { t, tc: tCount });
    }

    it("names the entries that failed with their reason, and offers the list and OK", async () => {
        const html = renderToStaticMarkup(
            <FileRemoveReport text={await text("", ["b.md", "drafts"])} onClose={noop} onCopy={() => true} />
        );
        expect(html).toContain('role="alertdialog"');
        expect(html).toContain("2 moved, 2 not moved");
        expect(html).toContain("The others went through.");
        expect(html).not.toMatch(/refreshed/);
        expect(html).toContain(">b.md<");
        expect(html).toContain(">drafts<");
        expect(html.match(/Permission denied/g)).toHaveLength(2);
        expect(html).toContain('data-testid="file-remove-copy"');
        expect(html).toContain("Copy the list");
        expect(html).toContain('data-testid="file-remove-ok"');
        expect(html).toMatch(/class="[^"]*molten-btn[^"]*"[^>]*data-testid="file-remove-ok"/);
    });

    it("has no list to copy when nothing failed, as after a stop", async () => {
        const html = renderToStaticMarkup(
            <FileRemoveReport
                text={{ title: "Stopped after 2 of 5", body: "3 items were left alone.", rows: [], copy: "" }}
                onClose={noop}
                onCopy={() => true}
            />
        );
        expect(html).toContain("Stopped after 2 of 5");
        expect(html).toContain("3 items were left alone.");
        expect(html).not.toContain("file-remove-copy");
        expect(html).not.toContain("file-remove-rows");
        expect(html).toContain("file-remove-ok");
    });

    it("lists the rows flat, divided by the block's hairlines, with no box of its own", async () => {
        const html = renderToStaticMarkup(
            <FileRemoveReport text={await text("dev-box", ["b.md"])} onClose={noop} onCopy={() => true} />
        );
        expect(html).toContain("df-block-rows");
        expect(html).toContain("1 not deleted");
        expect(html).not.toMatch(/class="[^"]*\b(border|rounded)[^"]*"[^>]*data-testid="file-remove-rows"/);
    });
});

describe("the overlay", () => {
    const plan = planRemoval("", [file("a.md"), file("b.md")]);
    const props = { onCancel: noop, onConfirm: noop, onClose: noop };

    it("is the question while asking, the report once something did not go through, and nothing otherwise", async () => {
        const report = await runRemoval(
            plan,
            { trash: async () => "failed", deleteOnConnection: async () => {}, refresh: noop },
            {}
        );
        const html = (state: RemovalState) => renderToStaticMarkup(<FileRemoveOverlay state={state} {...props} />);
        expect(html({ phase: "idle" })).toBe("");
        expect(html({ phase: "running", plan, index: 0, total: 2, stopping: false })).toBe("");
        expect(html({ phase: "asking", plan })).toContain("file-remove-question");
        expect(html({ phase: "report", plan, report })).toContain("file-remove-report");
    });
});

describe("the keys of a focused dialog", () => {
    function press(key: string, shiftKey = false) {
        return { key, shiftKey, stopPropagation: vi.fn(), preventDefault: vi.fn() };
    }
    const button = () => ({ focus: vi.fn() }) as unknown as HTMLElement;

    it("answers Escape like Cancel, and the window never sees it", () => {
        const e = press("Escape");
        const onEscape = vi.fn();
        dialogKeyDown(e, [button()], null, onEscape);
        expect(onEscape).toHaveBeenCalledTimes(1);
        expect(e.preventDefault).toHaveBeenCalled();
        expect(e.stopPropagation).toHaveBeenCalled();
    });

    it("keeps Enter and Space from reaching the listing, which would open the entry or preview it", () => {
        for (const key of ["Enter", " "]) {
            const e = press(key);
            const onEscape = vi.fn();
            dialogKeyDown(e, [button()], null, onEscape);
            expect(e.stopPropagation, key).toHaveBeenCalledTimes(1);
            expect(e.preventDefault, key).not.toHaveBeenCalled();
            expect(onEscape).not.toHaveBeenCalled();
        }
    });

    it("lets the other keys through: the panel holds them while the dialog is open", () => {
        for (const key of ["ArrowDown", "a", "Delete", "Backspace"]) {
            const e = press(key);
            dialogKeyDown(e, [button()], null, vi.fn());
            expect(e.stopPropagation, key).not.toHaveBeenCalled();
        }
    });

    it("keeps Tab inside the dialog, round its buttons", () => {
        const [first, last] = [button(), button()];
        const forward = press("Tab");
        keepDialogKeys(forward, [first, last], last as unknown as Element);
        expect(forward.preventDefault).toHaveBeenCalled();
        expect(first.focus).toHaveBeenCalled();
        const backward = press("Tab", true);
        keepDialogKeys(backward, [first, last], first as unknown as Element);
        expect(backward.preventDefault).toHaveBeenCalled();
        expect(last.focus).toHaveBeenCalled();
        const inside = press("Tab");
        keepDialogKeys(inside, [first, last], first as unknown as Element);
        expect(inside.preventDefault).not.toHaveBeenCalled();
    });
});
