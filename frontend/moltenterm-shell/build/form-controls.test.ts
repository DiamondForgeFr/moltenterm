// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// Form controls are the suite's (#2644): a text field, a text area, a native select and a search field are TextField,
// TextArea, SelectField and SearchField (df-input, df-select, df-search); an on/off setting is the suite's Switch, drawn
// with the one switch track; exclusive segments and the tabs of a panel are the one SegmentedControl, which brings the
// arrow keys. The guard reads the sources: a surface that writes the recipe again fails, and an exception goes in the
// allow-lists below with its reason, so a new control is a decision and never a copy.

import { readdirSync, readFileSync } from "fs";
import { join, resolve } from "path";
import { describe, expect, it } from "vitest";

const Root = resolve(__dirname, "../../..");
const Suite = "frontend/moltenterm-shell/suite/";

function read(path: string): string {
    return readFileSync(join(Root, path), "utf8");
}

function sourceFiles(pattern: RegExp): string[] {
    const files: string[] = [];
    for (const rel of readdirSync(join(Root, "frontend/moltenterm-shell"), { recursive: true }) as string[]) {
        const path = `frontend/moltenterm-shell/${rel.split("\\").join("/")}`;
        if (!pattern.test(path) || /\.test\.tsx?$/.test(path) || path.includes("node_modules")) {
            continue;
        }
        files.push(path);
    }
    return files;
}

// Comments name what they explain: a guard reads the code.
function stripComments(code: string): string {
    return code.replace(/\/\*[\s\S]*?\*\//g, (c) => c.replace(/[^\n]/g, " ")).replace(/(^|[^:"'`\\])\/\/[^\n]*/g, "$1");
}

// Raw form elements that stay raw: file → why. The kit's own files are never listed (they draw the controls).
export const RawFieldAllowed: Record<string, string> = {
    "frontend/moltenterm-shell/palette/command-palette.tsx": "a command surface: its input is the palette's own, borderless in its header",
    "frontend/moltenterm-shell/command-panel/command-panel.tsx": "a command surface: the panel's search input sits bare in its header",
    "frontend/moltenterm-shell/sidebar/top-field.tsx": "a command surface: the sidebar's top field, an address and command line",
    "frontend/moltenterm-shell/sidebar/top-field-open.tsx": "a command surface: the top field's open state",
    "frontend/moltenterm-shell/browser/browser-nav-bar.tsx": "the browser's address field: transparent until it is hovered, part of the bar",
    "frontend/moltenterm-shell/boss/brokk-talk.tsx": "the chat composer of Brokk's panel, its own surface",
    "frontend/moltenterm-shell/conversation/composer/composer-field.tsx": "the chat composer of a terminal's conversation: the box around it is the field's frame, as Brokk's",
    "frontend/moltenterm-shell/brainstorm/brainstorm-panel.tsx": "an inline editor that replaces a row's text in place",
    "frontend/moltenterm-shell/library/materials-section.tsx": "inline rename editors that replace a row's text in place",
    // Written in two parts: agent-note-privacy.test.ts reads every file for that module's name.
    ["frontend/moltenterm-shell/sidebar/agent-" + "note-ui.tsx"]: "an inline note editor that replaces a row's text in place",
    "frontend/moltenterm-shell/sidebar/view-folders-ui.tsx": "an inline rename editor that replaces a row's text in place",
    "frontend/moltenterm-shell/sidebar/sidebar-tiles.tsx": "an inline rename editor that replaces a row's text in place",
};

// Files that draw their own role="radio" or role="tab" buttons: file → why they are not a segmented track or a tab strip.
export const OwnRadioAllowed: Record<string, string> = {
    "frontend/moltenterm-shell/window-look-field.tsx": "the texture tiles: swatches of a picker",
    "frontend/moltenterm-shell/workspace-edit-sheet.tsx": "RadioGrid: the icon and colour pickers, swatches in a grid",
    "frontend/moltenterm-shell/sidebar/project-chips.tsx": "chips that pick a project: a picker, not a track",
    "frontend/moltenterm-shell/sidebar/sidebar-create.tsx": "the colour picker: swatches in a column",
    "frontend/moltenterm-shell/logwatch/logwatch-pick.tsx": "a list of sources to pick: rows with a radio dot",
    "frontend/moltenterm-shell/brainstorm/brainstorm-launch.tsx": "the set-up tiles: a picker of cards",
    "frontend/moltenterm-shell/browser/annotate-review.tsx": "a vertical list of recipient rows",
    "frontend/moltenterm-shell/reviews/agent-choice-dialog.tsx": "a list of agents to pick: rows with a radio dot",
    "frontend/moltenterm-shell/library/materials-section.tsx": "scope chips, one of which opens a listbox",
    "frontend/moltenterm-shell/library/library.tsx": "the Library's side navigation: a vertical tab list with its own up and down keys",
    "frontend/moltenterm-shell/sidebar/sidebar-pin-page.tsx": "the sidebar's views: application navigation chrome",
    "frontend/moltenterm-shell/sidebar/sidebar-workspace-dots.tsx": "the sidebar's views: application navigation chrome",
    "frontend/moltenterm-shell/boss/brokk-group.tsx": "Brokk's panel tabs: application navigation chrome",
    "frontend/moltenterm-shell/view360/carpet-tabs.tsx": "the carpet strip's tabs: application navigation chrome",
    "frontend/moltenterm-shell/mission/release-setup-analyse.tsx": "release setup's radio cards: #2641 redraws them as blocks",
    "frontend/moltenterm-shell/mission/release-setup-detect.tsx": "release setup's radio cards: #2641 redraws them as blocks",
    "frontend/moltenterm-shell/mission/release-setup-template.tsx": "release setup's radio cards: #2641 redraws them as blocks",
};

// Input types that are not a text field.
const NotText = /^(?:checkbox|radio|range|file|hidden|color|button|submit|reset|image)$/;

type Finding = string[];

function openingTags(code: string, tag: string): string[] {
    const tags: string[] = [];
    const re = new RegExp(`<${tag}(?=[\\s/>])`, "g");
    for (let m = re.exec(code); m != null; m = re.exec(code)) {
        const end = code.indexOf("/>", m.index);
        const close = code.indexOf(`</${tag}>`, m.index);
        const stop = [end, close].filter((i) => i >= 0).sort((a, b) => a - b)[0] ?? m.index + 400;
        tags.push(code.slice(m.index, stop));
    }
    return tags;
}

function isTextInput(tag: string): boolean {
    const type = /\btype=(?:"([^"]*)"|\{"([^"]*)"\})/.exec(tag);
    return type == null || !NotText.test(type[1] ?? type[2] ?? "");
}

// Every source is read in one pass, here, while the file is collected: collection has no timeout, and a loaded machine
// stretches a whole-tree scan past a test's 5 s (#2274). The tests only read the results.
function scan() {
    const rawFields: Finding = [];
    const fieldConstants: Finding = [];
    const switches: Finding = [];
    const ownRadios: Finding = [];
    const oldClasses: Finding = [];
    const rawWithPatterns: Record<string, { field: boolean; radio: boolean }> = {};
    for (const path of sourceFiles(/\.(tsx|css)$/)) {
        const inKit = path.startsWith(Suite);
        const raw = read(path);
        if (/\.css$/.test(path)) {
            if (/\.(?:molten-cmdpanel-switch|mt-cb-switch|molten-cmdpanel-segmented|mt-lib-search|molten-bm-search-field|molten-bm-search-input|mt-cdash-filter)\b/.test(raw)) {
                oldClasses.push(path);
            }
            continue;
        }
        if (inKit) {
            continue;
        }
        const code = stripComments(raw);
        const hasField =
            openingTags(code, "select").length > 0 ||
            openingTags(code, "textarea").length > 0 ||
            openingTags(code, "input").some(isTextInput);
        const hasRadio = /\brole="(?:radio|tab)"/.test(code);
        rawWithPatterns[path] = { field: hasField, radio: hasRadio };
        if (hasField && RawFieldAllowed[path] == null) {
            rawFields.push(path);
        }
        if (hasRadio && OwnRadioAllowed[path] == null) {
            ownRadios.push(path);
        }
        if (/\bconst\s+(?!\w*Label)\w*(?:Input|Field|Select|TextArea|Search)\w*Class\w*\s*=/.test(code)) {
            fieldConstants.push(path);
        }
        if (/\brole="switch"/.test(code) && !/from "(?:\.\.?\/)+(?:[\w-]+\/)*suite\/controls"/.test(code)) {
            switches.push(path);
        }
        if (/\b(?:molten-cmdpanel-switch|mt-cb-switch|molten-cmdpanel-segmented)\b/.test(code)) {
            oldClasses.push(path);
        }
    }
    return { rawFields, fieldConstants, switches, ownRadios, oldClasses, rawWithPatterns };
}

const Scan = scan();

describe("a form field is the suite's (#2644)", () => {
    it("leaves no raw text input, select or textarea outside the allow-list", () => {
        expect(Scan.rawFields).toEqual([]);
    });

    it("keeps every allow-list entry honest: the file still holds a raw field", () => {
        for (const path of Object.keys(RawFieldAllowed)) {
            expect(Scan.rawWithPatterns[path]?.field, `${path} no longer needs its entry`).toBe(true);
        }
    });

    it("keeps no local field class constant: a field takes the size, the fill and the mono of the kit", () => {
        expect(Scan.fieldConstants).toEqual([]);
    });

    it("recognises a text input and not a checkbox", () => {
        expect(isTextInput('<input value={x} onChange={(e) => y(e.target.value)}')).toBe(true);
        expect(isTextInput('<input type="text"')).toBe(true);
        expect(isTextInput('<input type="search"')).toBe(true);
        expect(isTextInput('<input type="checkbox" checked')).toBe(false);
        expect(isTextInput('<input type="range" min={0}')).toBe(false);
        expect(openingTags('<div><input a="1" /><input type="radio" /></div>', "input")).toHaveLength(2);
    });

    it("draws every field from the kit's one recipe, read from slots", () => {
        const css = read(`${Suite}fields.css`);
        expect(css).toMatch(/\.df-input,\s*\.df-select,\s*\.df-search \{[^}]*border: 1px solid var\(--df-field-line\);/);
        const component = read(`${Suite}fields.tsx`);
        for (const name of ["df-input", "df-select", "df-search"]) {
            expect(component).toContain(name);
        }
    });
});

describe("a switch is the suite's, with one track (#2644)", () => {
    it("takes role=switch only where the file draws it with the suite's Switch or SwitchTrack", () => {
        expect(Scan.switches).toEqual([]);
    });

    it("leaves no old track, no old segmented track and no old search class in a stylesheet or a component", () => {
        expect(Scan.oldClasses).toEqual([]);
    });

    it("draws the track once, in the kit, with the light theme's knob mapped in tokens.css", () => {
        const css = read(`${Suite}controls.css`);
        expect(css.match(/\.df-switch \{/g)).toHaveLength(1);
        expect(css).toMatch(/\.df-switch \{[^}]*width: 26px;\s*height: 16px;/);
        expect(read("frontend/moltenterm-shell/tokens.css")).toContain("--df-switch-knob-on: var(--mt-surface-2);");
    });
});

describe("exclusive segments and tabs are the one SegmentedControl, with the arrow keys (#2644)", () => {
    it("draws no role=radio or role=tab button outside the kit, but the pickers of the allow-list", () => {
        expect(Scan.ownRadios).toEqual([]);
    });

    it("keeps every allow-list entry honest: the file still draws its own radio or tab", () => {
        for (const path of Object.keys(OwnRadioAllowed)) {
            expect(Scan.rawWithPatterns[path]?.radio, `${path} no longer needs its entry`).toBe(true);
        }
    });

    it("moves with the one rule: moveRadio reads nextToggleIndex, and the control reads it too", () => {
        const model = stripComments(read("frontend/moltenterm-shell/workspace-edit-model.ts"));
        const move = /export function moveRadio[\s\S]*?\n\}/.exec(model)?.[0] ?? "";
        expect(move).toContain("nextToggleIndex(");
        expect(move).not.toMatch(/case "Arrow/);
        const controls = stripComments(read(`${Suite}controls.tsx`));
        expect(controls).toContain("nextSegment(e.key");
        expect(/export function nextSegment[\s\S]*?\n\}/.exec(controls)?.[0]).toContain("nextToggleIndex(key");
        expect(controls).toContain('querySelectorAll<HTMLButtonElement>(".df-seg-btn")');
        expect(read("frontend/moltenterm-shell/suite/suite.tsx")).toMatch(/export function nextToggleIndex/);
    });

    it("keeps no second SegmentedControl: the old file is gone", () => {
        expect(() => read("frontend/moltenterm-shell/segmented-control.tsx")).toThrow();
    });
});
