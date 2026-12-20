// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The "Where it runs" menu of the Jobs tab (#2984, FR-MC-053, AC-2) and the row that says what a change did. A choice rewrites
// the project's pipeline file, so the menu must pick on a click, Enter or Space only: the arrows move the focus and write
// nothing. There is no DOM to mount in these tests, so the menu is read as markup and its handlers are called with the event
// they would get.

import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { WhereChangeRow, WhereChoiceList, moveChoiceFocus } from "./ci-jobs-where";
import type { JobWhere, WhereChoice, WhereMenuItem } from "./ci-jobs-where-model";
import type { CiPlacementResult } from "./mission-model";

const Items: WhereMenuItem[] = [
    { choice: "default", label: "Project default", note: "Here: nothing declared." },
    { choice: "local", label: "This computer", note: "Always here." },
    { choice: "remote", label: "GitHub, every run", note: "ci.yml › Backend gives its verdict." },
    { choice: "loaded", label: "GitHub when this computer is loaded", note: "Here while a slot is open." },
];

type Node = { type?: unknown; props?: { children?: unknown; [key: string]: unknown } };

// The menu as React elements: the list, and the buttons inside it, without a DOM.
function menuElement(onChoose: (choice: WhereChoice) => void, own: JobWhere["own"] = "default"): Node {
    return WhereChoiceList({
        label: "Where Vitest runs",
        items: Items,
        own,
        selectedLabel: "Selected",
        onChoose,
    }) as Node;
}

function buttonsOf(menu: Node): Node[] {
    const rows = menu.props.children as Node[];
    return rows.map((row) => (row.props.children as Node[])[0]);
}

// What a key press on `focused` of `rows` would carry, with the rows' focus calls recorded.
function keyEvent(key: string, focused: number, focus: ReturnType<typeof vi.fn>[]) {
    const rows = focus.map((fn) => ({ focus: fn }));
    return {
        key,
        target: rows[focused],
        currentTarget: { querySelectorAll: () => rows },
        preventDefault: vi.fn(),
        stopPropagation: vi.fn(),
    };
}

describe("the choices of a job's menu", () => {
    it("are menu items of buttons, not radios: a native radio picks on an arrow key", () => {
        const html = renderToStaticMarkup(
            <WhereChoiceList
                label="Where Vitest runs"
                items={Items}
                own="remote"
                selectedLabel="Selected"
                onChoose={() => {}}
            />
        );
        expect(html).not.toContain('type="radio"');
        expect(html).toContain('role="menu"');
        expect(html.match(/<button type="button" role="menuitemradio"/g)).toHaveLength(4);
        expect(html.match(/aria-checked="true"/g)).toHaveLength(1);
        expect(html).toMatch(/aria-checked="true"[^>]*data-where-choice="remote"/);
        expect(html.match(/Selected/g)).toHaveLength(1);
    });

    it("pick on a click, and only on a click, Enter or Space of the focused button", () => {
        const onChoose = vi.fn();
        const buttons = buttonsOf(menuElement(onChoose));
        (buttons[2].props.onClick as () => void)();
        expect(onChoose).toHaveBeenCalledTimes(1);
        expect(onChoose).toHaveBeenCalledWith("remote");
        // A button that has the focus turns Enter and Space into this click, and nothing else of the menu listens to a key
        // that picks: the key handler is the focus mover alone.
        expect(buttons.every((button) => typeof button.props.onKeyDown === "undefined")).toBe(true);
    });

    it("let an arrow key move the focus and write nothing", () => {
        const onChoose = vi.fn();
        const menu = menuElement(onChoose);
        const onKeyDown = menu.props.onKeyDown as (e: unknown) => void;
        expect(onKeyDown).toBe(moveChoiceFocus);
        const cases: [string, number, number][] = [
            ["ArrowDown", 0, 1],
            ["ArrowDown", 3, 0],
            ["ArrowUp", 0, 3],
            ["ArrowUp", 2, 1],
            ["Home", 2, 0],
            ["End", 1, 3],
        ];
        for (const [key, from, to] of cases) {
            const focus = Items.map(() => vi.fn());
            const event = keyEvent(key, from, focus);
            onKeyDown(event);
            expect(event.preventDefault).toHaveBeenCalledTimes(1);
            expect(focus.map((fn) => fn.mock.calls.length)).toEqual(focus.map((_, i) => (i === to ? 1 : 0)));
        }
        expect(onChoose).not.toHaveBeenCalled();
    });

    it("leave Enter, Space, Tab and the letters to the button that has the focus", () => {
        const onChoose = vi.fn();
        const onKeyDown = menuElement(onChoose).props.onKeyDown as (e: unknown) => void;
        for (const key of ["Enter", " ", "Tab", "Escape", "a"]) {
            const focus = Items.map(() => vi.fn());
            const event = keyEvent(key, 1, focus);
            onKeyDown(event);
            expect(event.preventDefault).not.toHaveBeenCalled();
            expect(focus.every((fn) => fn.mock.calls.length === 0)).toBe(true);
        }
        expect(onChoose).not.toHaveBeenCalled();
    });
});

describe("what a change of placement says", () => {
    function result(more: Partial<CiPlacementResult> = {}): CiPlacementResult {
        return {
            dir: "/p",
            job: "vitest",
            changed: true,
            file: "/p/.molten/project.json",
            folder: "/p",
            inproject: true,
            ...more,
        };
    }
    const where = { checkout: "" } as JobWhere;

    it("names the file the engine wrote, not the project's file by name", () => {
        const here = renderToStaticMarkup(<WhereChangeRow change={{ result: result() }} where={where} />);
        expect(here).toContain("Written to /p/.molten/project.json.");
        const worktree = renderToStaticMarkup(
            <WhereChangeRow
                change={{ result: result({ file: "/w/job/.molten/project.json", inproject: false }) }}
                where={where}
            />
        );
        expect(worktree).toContain("Written to /w/job/.molten/project.json of this checkout. Runs read /p");
        const same = renderToStaticMarkup(
            <WhereChangeRow change={{ result: result({ changed: false }) }} where={where} />
        );
        expect(same).toContain("/p/.molten/project.json already says it");
    });

    it("shows the checker's warnings as the tool wrote them, in a code well, never as the interface's own words", () => {
        const warning = 'job "vitest": remotejobs names a job no workflow has';
        const html = renderToStaticMarkup(
            <WhereChangeRow change={{ result: result({ warnings: [warning, "second one"] }) }} where={where} />
        );
        expect(html).toContain("The pipeline checker reports, as it wrote it:");
        expect(html).toMatch(
            /<code[^>]*data-testid="ci-job-where-warnings"[^>]*>job &quot;vitest&quot;: remotejobs names a job no workflow has\nsecond one<\/code>/
        );
        const none = renderToStaticMarkup(<WhereChangeRow change={{ result: result() }} where={where} />);
        expect(none).not.toContain("ci-job-where-warnings");
    });
});
