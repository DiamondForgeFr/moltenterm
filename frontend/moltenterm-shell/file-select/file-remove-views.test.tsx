// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// What the panel shows of Move to trash and Delete permanently (FR-FILE-006 AC-6, AC-7, AC-11, TC-FILE-006): the question,
// the line of a long run, and the report, rendered to markup, and the keys of a focused dialog. No clock, no files.

import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { t, tCount } from "../i18n/i18n";
import frLocale from "../i18n/locales/fr.json";
import { makeBulkCancel } from "./bulk";
import { planRemoval, reportText, runRemoval } from "./file-remove";
import {
    describedByIds,
    dialogKeyDown,
    FileRemoveLine,
    FileRemoveOverlay,
    FileRemoveQuestion,
    FileRemoveReport,
    keepDialogKeys,
    LineDelayMs,
    returnFocus,
} from "./file-remove-views";
import type { SelectionEntry } from "./selection";
import type { RemovalState } from "./use-file-remove";

const file = (name: string): SelectionEntry => ({ path: `~/work/demo/${name}`, name, isDir: false });
const folder = (name: string): SelectionEntry => ({ path: `~/work/demo/${name}`, name, isDir: true });
const noop = () => {};

function question(conn: string, entries: SelectionEntry[]): string {
    return renderToStaticMarkup(
        <FileRemoveQuestion plan={planRemoval(conn, entries)} onCancel={noop} onConfirm={noop} />
    );
}

// The ids a dialog is described by, in reading order.
function describedBy(html: string): string[] {
    const attribute = html.match(/aria-describedby="([^"]*)"/);
    return attribute == null || attribute[1] === "" ? [] : attribute[1].split(" ");
}

// The text of the element that carries an id, markup left out.
function textOf(html: string, id: string): string {
    const start = html.indexOf(`id="${id}"`);
    const open = html.indexOf(">", start);
    let depth = 1;
    const at = open + 1;
    const tag = /<(\/?)([a-z0-9]+)[^>]*?(\/?)>/gi;
    tag.lastIndex = at;
    let end = html.length;
    for (let m = tag.exec(html); m != null; m = tag.exec(html)) {
        const selfClosing = m[3] === "/" || ["br", "img", "input", "hr"].includes(m[2].toLowerCase());
        if (m[1] === "/") {
            depth--;
        } else if (!selfClosing) {
            depth++;
        }
        if (depth === 0) {
            end = m.index;
            break;
        }
    }
    return html
        .slice(at, end)
        .replace(/<[^>]*>/g, "")
        .trim();
}

describe("the question", () => {
    it("is an alert dialog named by its title and described by its body, over the listing", () => {
        const html = question("", [file("a.md"), file("b.md"), folder("drafts")]);
        expect(html).toContain('role="alertdialog"');
        expect(html).toMatch(/aria-labelledby="([^"]+)"[^>]*aria-describedby="([^"]+)"/);
        const [, titleId] = html.match(/aria-labelledby="([^"]+)"[^>]*aria-describedby="([^"]+)"/);
        expect(html).toContain(`id="${titleId}"`);
        for (const id of describedBy(html)) {
            expect(html).toContain(`id="${id}"`);
        }
        expect(html).toContain("df-pane-overlay");
        expect(html).toContain('data-tone="dim"');
        expect(html).toContain("Move 3 items to the trash?");
        expect(html).toContain("2 files and 1 folder: a.md, b.md, drafts.");
        expect(html).toContain("You can restore them from the trash of this computer.");
    });

    // #2899 review (item 10): a screen reader hears what the dialog tells, not only its first line. The overlay covers the
    // listing only (the panel's header, the other panels and the window's shortcuts stay live), so the dialog does not claim
    // the page: the listing it covers is held by `inert` where it is drawn (round 2, item 1).
    it("does not claim to be modal, and is described by all it tells: the entries and the note that the trash can restore them", () => {
        const html = question("", [file("a.md"), file("b.md")]);
        expect(html).toContain('aria-modal="false"');
        expect(html).not.toContain('aria-modal="true"');
        const ids = describedBy(html);
        expect(ids).toHaveLength(2);
        expect(textOf(html, ids[0])).toBe("2 files: a.md, b.md.");
        expect(textOf(html, ids[1])).toBe("You can restore them from the trash of this computer.");
    });

    it("on a connection is described by the entries and by the warning that it cannot be undone", () => {
        const html = question("dev-box", [file("a.md")]);
        expect(html).toContain('aria-modal="false"');
        expect(html).not.toContain('aria-modal="true"');
        const ids = describedBy(html);
        expect(ids).toHaveLength(2);
        expect(textOf(html, ids[0])).toBe("1 file: a.md.");
        expect(textOf(html, ids[1])).toBe("dev-box has no trash: this cannot be undone.");
    });

    it("names the parts of its description once each, and by ids that exist", () => {
        for (const conn of ["", "dev-box"]) {
            const html = question(conn, [file("a.md"), file("b.md")]);
            const ids = describedBy(html);
            expect(new Set(ids).size, conn).toBe(ids.length);
            for (const id of ids) {
                expect(html.split(`id="${id}"`).length - 1, `${conn} ${id}`).toBe(1);
            }
        }
    });

    it("joins the ids it describes by, skipping what is absent", () => {
        expect(describedByIds("a", null, "c")).toBe("a c");
        expect(describedByIds(null, null)).toBe("");
        expect(describedByIds("a")).toBe("a");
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
        return reportText(plan, report, { t, tc: tCount }, "");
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

    it("does not claim to be modal either, like the question", async () => {
        const html = renderToStaticMarkup(
            <FileRemoveReport text={await text("", ["b.md"])} onClose={noop} onCopy={() => true} />
        );
        expect(html).toContain('aria-modal="false"');
        expect(html).not.toContain('aria-modal="true"');
        expect(html).toContain('role="alertdialog"');
        for (const id of describedBy(html)) {
            expect(html).toContain(`id="${id}"`);
        }
    });

    // #2899 review (item 10): the backend's own words, which may not be in the developer's language, are shown under the
    // panel's sentence and never alone.
    it("shows a backend reason with no translation under its own sentence, not alone in English", () => {
        const html = renderToStaticMarkup(
            <FileRemoveReport
                text={{
                    title: "1 not deleted",
                    body: "",
                    rows: [
                        { name: "a.md", isDir: false, why: "It could not be removed", detail: "Read-only file system" },
                        { name: "b.md", isDir: false, why: "Permission denied" },
                    ],
                    copy: "",
                }}
                onClose={noop}
                onCopy={() => true}
            />
        );
        const why = html.indexOf("It could not be removed");
        const detail = html.indexOf("Read-only file system");
        expect(why).toBeGreaterThan(0);
        expect(detail).toBeGreaterThan(why);
        expect(html.match(/data-testid="file-remove-detail"/g)).toHaveLength(1);
        expect(html).toMatch(/data-testid="file-remove-detail">Read-only file system</);
    });

    it("tells an entry that did not answer apart from one that was refused", async () => {
        const plan = planRemoval("dev-box", [file("a.md"), file("b.md")]);
        const report = await runRemoval(
            plan,
            {
                trash: async () => "trashed",
                deleteOnConnection: async (entry) => {
                    throw new Error(entry.name === "a.md" ? "permission denied" : "EC-TIME: timeout waiting for response");
                },
                refresh: noop,
            },
            { cancel: makeBulkCancel() }
        );
        const html = renderToStaticMarkup(
            <FileRemoveReport text={reportText(plan, report, { t, tc: tCount }, "")} onClose={noop} onCopy={() => true} />
        );
        expect(html).toContain("1 not deleted, 1 without an answer");
        expect(html).toContain("Permission denied");
        expect(html).toContain("No answer in time, it may still be running");
        expect(html).not.toMatch(/2 not deleted/);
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

// #2899 round 2 (item 1): the listing under a dialog is `inert` while it is open, and an inert element does not take the
// focus. React takes the dialog out and the attribute off in one commit, and the dialog's own cleanup runs before the
// attribute is gone, so the focus goes back after the commit, and never to an element that is still held.
describe("the focus when a dialog closes", () => {
    function listingRow(inert: boolean) {
        const row = {
            isConnected: true,
            focus: vi.fn(),
            closest: vi.fn((selector: string) => (selector === "[inert]" && inert ? {} : null)),
        };
        return row as unknown as HTMLElement & { focus: ReturnType<typeof vi.fn>; closest: ReturnType<typeof vi.fn> };
    }
    function deferred() {
        const queue: (() => void)[] = [];
        return { defer: (run: () => void) => queue.push(run), flush: () => queue.splice(0).forEach((run) => run()) };
    }

    it("gives the focus back to the listing once the commit that frees it is over, not while the dialog's cleanup runs", () => {
        const row = listingRow(false);
        const later = deferred();
        returnFocus(row, later.defer);
        expect(row.focus).not.toHaveBeenCalled();
        later.flush();
        expect(row.focus).toHaveBeenCalledTimes(1);
    });

    it("leaves the focus alone when the element is still inert, which could not take it", () => {
        const row = listingRow(true);
        const later = deferred();
        returnFocus(row, later.defer);
        later.flush();
        expect(row.focus).not.toHaveBeenCalled();
    });

    it("leaves the focus alone when the element is gone", () => {
        const row = listingRow(false);
        (row as { isConnected: boolean }).isConnected = false;
        const later = deferred();
        returnFocus(row, later.defer);
        later.flush();
        expect(row.focus).not.toHaveBeenCalled();
    });
});

describe("the keys of a focused dialog", () => {
    function press(key: string, shiftKey = false, repeat = false) {
        return { key, shiftKey, repeat, stopPropagation: vi.fn(), preventDefault: vi.fn() };
    }
    const button = () => ({ focus: vi.fn() }) as unknown as HTMLElement;

    // #2899 review (item 3): a key held down is one press. The focused button presses on its own Enter or Space, and its
    // auto-repeat must press nothing: the browser would click it again, and an answer would be given twice.
    it("answers Escape once, not again for its auto-repeat, and the window never sees either", () => {
        const onEscape = vi.fn();
        const first = press("Escape");
        dialogKeyDown(first, [button()], null, onEscape);
        const repeats = [press("Escape", false, true), press("Escape", false, true)];
        for (const e of repeats) {
            dialogKeyDown(e, [button()], null, onEscape);
            expect(e.preventDefault).toHaveBeenCalled();
            expect(e.stopPropagation).toHaveBeenCalled();
        }
        expect(onEscape).toHaveBeenCalledTimes(1);
    });

    it("keeps the repeat of Enter and Space from clicking the focused button again", () => {
        for (const key of ["Enter", " "]) {
            const e = press(key, false, true);
            dialogKeyDown(e, [button()], null, vi.fn());
            expect(e.stopPropagation, key).toHaveBeenCalledTimes(1);
            expect(e.preventDefault, key).toHaveBeenCalledTimes(1);
        }
    });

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

// #2899 review (item 10): French sets a no-break space before "?", "!", ":" and ";", and inside « », so a title never
// breaks a line in front of its question mark.
describe("the words of the question in French", () => {
    const fr = frLocale.fileRemove;

    it("put a no-break space before the question mark of each title, never a plain one", () => {
        for (const title of [fr.question.titleTrash, fr.question.titleDelete]) {
            expect(title).toMatch(/\u00a0\?$/);
            expect(title).not.toMatch(/ \?/);
        }
    });

    it("hold no plain space before any of the marks French spaces, in every text of the feature", () => {
        const texts: string[] = [];
        const walk = (node: unknown) => {
            if (typeof node === "string") {
                texts.push(node);
            } else if (node != null && typeof node === "object") {
                Object.values(node).forEach(walk);
            }
        };
        walk(fr);
        expect(texts.length).toBeGreaterThan(20);
        expect(texts.filter((text) => / [?!:;]/.test(text))).toEqual([]);
    });

    it("keep the guillemets of the menu's own line with their no-break spaces", () => {
        expect(frLocale.fileSelect.menu.only).toBe("Seulement «\u00a0{name}\u00a0»");
    });
});
