// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The section recipes are the suite's (#2641, "Section blocks" in AGENTS.md): a titled group of controls or information is
// a SectionBlock, a list in a block is BlockRows, a sub-heading is a GroupHeader, a section that folds is `collapsible`,
// and a block whose body opens on rows or a band opens with its `summary`. The guard reads the sources of the surfaces
// the ticket migrated (Integration, the release setup, the Library, the agent's window) and fails when one draws the
// recipe again: a bordered card of its own, a section heading of its own, hand-divided rows, small capitals, a band glued
// under the line, a chevron that folds a section. An exception goes in the allow-lists below with its reason; the tests
// that scan read the whole tree while the file is collected, since collection has no timeout (AGENTS.md, "Whole-tree
// scans in vitest").

import { readdirSync, readFileSync } from "fs";
import { join, resolve } from "path";
import { describe, expect, it } from "vitest";

const Root = resolve(__dirname, "../../..");
const Shell = "frontend/moltenterm-shell";
const Migrated = ["mission", "reviews", "library", "agent-info"].map((dir) => `${Shell}/${dir}/`);

// file → why a bordered box of this size is a content card, not a section.
const CardAllowed: Record<string, string> = {
    "frontend/moltenterm-shell/reviews/reviews-all-sections.tsx":
        "AllProblemLines: the lines on top of All projects, standing where the lanes would be, never a section",
    "frontend/moltenterm-shell/mission/release-setup-prepared.tsx":
        "the Sources disclosure of the prepared step: a details of technical content inside the page, not a section",
    "frontend/moltenterm-shell/mission/release-setup-describe.tsx":
        "the all-choices disclosure of the description step: a details, not a section",
    "frontend/moltenterm-shell/mission/release-setup-update.tsx":
        "the all-choices disclosure of the update step: a details, not a section",
    "frontend/moltenterm-shell/mission/release-setup-plain.tsx":
        "the technical-details disclosure of the plain flow: a details, not a section",
    "frontend/moltenterm-shell/reviews/reviews-owners.tsx":
        "OthersWaitLine: a calm dashed note under the list, not a section",
};

// file → why small capitals of its own are not a heading of a section or a list.
const CapsAllowed: Record<string, string> = {
    "frontend/moltenterm-shell/mission/line-map.tsx": "a caption of the Line map's drawing, not a heading of a block",
    "frontend/moltenterm-shell/reviews/agent-choice-dialog.tsx": "a group label of a dialog's choice list",
    "frontend/moltenterm-shell/reviews/merged-history-window.tsx":
        "the sticky day heading of the history window's own scrolling list",
};

// file → why a list of rows divided by hand is not a section's list. Each is a list that is not in a block: a dialog, a
// window, a popover, a card of the Project view, or a surface outside what #2641 migrates, which a follow-up ticket
// gives a standalone row list (BlockRows bleeds to a block's edges and means nothing outside one). The setup wizard's
// lists (#2760) are the one exception: they sit in a block's body under a group label or before the block's notes, flat
// since the no-frame-in-frame rule, and keep the body's padding until the wizard's own validation moves them to BlockRows.
const DividedAllowed: Record<string, string> = {
    "frontend/moltenterm-shell/worktree-close.tsx": "the rows of the close dialog's worktrees: a dialog list",
    "frontend/moltenterm-shell/mission/release-setup-analyse.tsx":
        "the understood points of the setup's analysis: rows of a setup block, kept inside its body padding (#2760)",
    "frontend/moltenterm-shell/mission/release-setup-plain.tsx":
        "the steps of the technical details: a list in a folding note on the step's page, not in a block",
    "frontend/moltenterm-shell/mission/release-setup-prepared.tsx":
        "the files the pull request writes: rows of a setup block followed by its notes, kept inside its body padding (#2760)",
    "frontend/moltenterm-shell/mission/release-setup-proposal.tsx":
        "the agent's proposed changes: rows of a setup block followed by its rejected ones, kept inside its body padding (#2760)",
    "frontend/moltenterm-shell/mission/release-setup-update.tsx":
        "the changes of an update, by group under a label: rows of a setup block, kept inside its body padding (#2760)",
    "frontend/moltenterm-shell/agent-links/agent-links-menu.tsx": "the links popover's rows: a popover, not a section",
    "frontend/moltenterm-shell/downloads/downloads-view.tsx": "the Downloads view's lists: outside the migrated surfaces",
    "frontend/moltenterm-shell/settings/settings-site-lists.tsx": "the site lists of Settings: outside the migrated surfaces",
    "frontend/moltenterm-shell/shortcuts/shortcuts-sheet.tsx": "the shortcuts sheet's rows: a sheet, not a section",
    "frontend/moltenterm-shell/mission/adapter-steps.tsx":
        "the stacked rows of the Project steps card: a quarter-width card of the Project view, not a block body",
    "frontend/moltenterm-shell/mission/runs-view.tsx": "the trust prompt's command list: a dialog list",
    "frontend/moltenterm-shell/reviews/merged-history-window.tsx": "the merged history's rows: a window",
    "frontend/moltenterm-shell/reviews/reviews-batch.tsx": "the batch merge's confirmation list: a dialog",
    "frontend/moltenterm-shell/reviews/reviews-legend.tsx": "the legend's rows: a popover",
    "frontend/moltenterm-shell/reviews/reviews-security-fix.tsx":
        "the dependency rows of the security fix block, and the advisories inside an open one (#2748): the body of an alert card of its own, which is no SectionBlock, inset by the card's padding and by the open row's indent, so flush rows would break the validated mockup",
};

// file → why a chevron that turns beside a title is a disclosure of a row, not the fold of a section.
const ChevronAllowed: Record<string, string> = {
    "frontend/moltenterm-shell/reviews/reviews-notes-view.tsx": "a note's row opens its body: a row disclosure",
};

function read(path: string): string {
    return readFileSync(join(Root, path), "utf8");
}

function sourceFiles(pattern: RegExp): string[] {
    const files: string[] = [];
    for (const rel of readdirSync(join(Root, Shell), { recursive: true }) as string[]) {
        const path = `${Shell}/${rel.split("\\").join("/")}`;
        if (!pattern.test(path) || /\.test\.tsx?$/.test(path) || path.includes("node_modules")) {
            continue;
        }
        files.push(path);
    }
    return files;
}

const migrated = (path: string) => Migrated.some((dir) => path.startsWith(dir));

// The opening tag of a component, from its `<` to its closing `>`, through the braces and quotes of its props.
function openingTag(text: string, from: number): string {
    let depth = 0;
    let quote = "";
    for (let i = from; i < text.length; i++) {
        const c = text[i];
        if (quote) {
            if (c === quote && text[i - 1] !== "\\") {
                quote = "";
            }
            continue;
        }
        if (c === '"' || c === "'" || c === "`") {
            quote = c;
        } else if (c === "{") {
            depth++;
        } else if (c === "}") {
            depth--;
        } else if (c === ">" && depth === 0 && text[i - 1] !== "=") {
            return text.slice(from, i + 1);
        }
    }
    return "";
}

function stringLiterals(text: string): string[] {
    return text.match(/"[^"\n]*"|'[^'\n]*'|`[^`]*`/g) ?? [];
}

// The BlockRows that open on an EmptyLine of a block's padding (`pad="block"`), straight or as the true branch of a
// ternary: the empty text of a block written by hand (#2831), which BlockEmpty draws once, centred between the chip and
// the bottom border. An EmptyLine of a list's or a popover's own padding is another thing.
function handWrittenEmpty(code: string): number {
    let found = 0;
    for (const m of code.matchAll(/<BlockRows\b/g)) {
        const tag = openingTag(code, m.index);
        const after = code.slice(m.index + tag.length).trimStart();
        const line = /^(?:\{[^<]*?\?\s*\(?\s*)?(<EmptyLine\b)/.exec(after);
        if (line != null && /\bpad="block"/.test(openingTag(after, line[0].length - line[1].length))) {
            found++;
        }
    }
    return found;
}

const CardTokens = [/\brounded-(?:4|6)\b/, /(?:^|\s)border(?:\s|$)/, /\bborder-border(?:\/\d+)?\b/, /\b(?:p|px)-3\b/];

function scan() {
    const tsx = sourceFiles(/\.tsx$/);
    const css = sourceFiles(/\.css$/);
    const cards: string[] = [];
    const names: string[] = [];
    const caps: string[] = [];
    const divided: string[] = [];
    const chevrons: string[] = [];
    const glued: string[] = [];
    const unsummarised: string[] = [];
    const emptyRows: string[] = [];
    for (const path of tsx) {
        const code = read(path);
        const inScope = migrated(path);
        if (/last:border-b-0|last:border-0|divide-y/.test(code)) {
            divided.push(path);
        }
        if (path !== `${Shell}/suite/empty-line.tsx` && handWrittenEmpty(code) > 0) {
            emptyRows.push(path);
        }
        if (!inScope) {
            continue;
        }
        if (stringLiterals(code).some((lit) => CardTokens.every((re) => re.test(lit)))) {
            cards.push(path);
        }
        const declared = code.match(
            /\b(?:const|let|function|class|type)\s+(?:SectionClass|BlockClass|ChipClass|SectionTitle|SectionHeading|BlockHeader|SubTitle)\b/g
        );
        if (declared != null) {
            names.push(`${path}: ${declared.join(", ")}`);
        }
        if (stringLiterals(code).some((lit) => /\buppercase\b/.test(lit) && /\btext-1[01]\b/.test(lit))) {
            caps.push(path);
        }
        if (/(?:fa-chevron-right|ChevronRight)/.test(code) && /\brotate-90\b/.test(code)) {
            chevrons.push(path);
        }
        // The CI/CD panel's blocks open on a band flush under the line by design (#2694): the rule is for the sections that
        // open with a summary.
        for (const m of /\/(?:reviews|agent-info|library)\/|release-setup/.test(path)
            ? code.matchAll(/<GroupHeader\b/g)
            : []) {
            const tag = openingTag(code, m.index);
            if (/form="band"/.test(tag) && /\bfirst\b/.test(tag)) {
                glued.push(path);
            }
        }
        if (/\/(?:reviews|agent-info|library)\//.test(path) || /release-setup/.test(path)) {
            for (const m of code.matchAll(/<(?:SectionBlock|ReviewsSection|SetupBlock)\b/g)) {
                const tag = openingTag(code, m.index);
                const after = code.slice(m.index + tag.length).trimStart();
                if (/^<(?:BlockRows|GroupHeader[^>]*form="band")/.test(after) && !/\bsummary=/.test(tag)) {
                    unsummarised.push(`${path}: ${tag.slice(0, 60)}`);
                }
            }
        }
    }
    const textTransform = css
        .filter((path) => migrated(path))
        .filter((path) => /text-transform:\s*uppercase/.test(read(path)));
    return { cards, names, caps, divided, chevrons, glued, unsummarised, emptyRows, textTransform };
}

const Scan = scan();

describe("a section is drawn by the suite, not by the surface (#2641)", () => {
    it("draws no bordered card of its own for a titled group in a migrated surface", () => {
        const found = Scan.cards.filter((path) => CardAllowed[path] == null);
        expect(found, "a bordered rounded box with its own padding: use SectionBlock (or allow it with a reason)").toEqual(
            []
        );
    });

    it("keeps the allow-lists honest: each file still has what it is excused for", () => {
        expect(Object.keys(CardAllowed).filter((path) => !Scan.cards.includes(path))).toEqual([]);
        expect(Object.keys(DividedAllowed).filter((path) => !Scan.divided.includes(path))).toEqual([]);
        expect(Object.keys(ChevronAllowed).filter((path) => !Scan.chevrons.includes(path))).toEqual([]);
        expect(Object.keys(CapsAllowed).filter((path) => !Scan.caps.includes(path))).toEqual([]);
    });

    it("declares no section heading, block header, chip or title recipe of its own", () => {
        expect(Scan.names).toEqual([]);
        for (const gone of [
            "reviews/reviews-section-heading.tsx",
            "mission/cicd-panels.tsx",
        ]) {
            expect(() => read(`${Shell}/${gone}`), gone).toThrow();
        }
    });

    it("lists no rows divided by hand outside the lists the allow-list names", () => {
        const found = Scan.divided.filter((path) => DividedAllowed[path] == null);
        expect(found, "last:border-b-0 or divide-y: a list in a block is BlockRows").toEqual([]);
    });

    it("writes no small capitals of its own: a label over a list is a GroupHeader", () => {
        expect(Scan.caps.filter((path) => CapsAllowed[path] == null)).toEqual([]);
        expect(Scan.textTransform, "text-transform: uppercase in a migrated stylesheet").toEqual([]);
    });

    it("never glues a band under the block's line: a band that follows a summary is not `first`", () => {
        expect(Scan.glued).toEqual([]);
    });

    it("opens a block that starts on rows or a band with its summary", () => {
        expect(Scan.unsummarised).toEqual([]);
    });

    it("folds a section through the kit: no chevron that turns beside a title in a migrated surface", () => {
        expect(Scan.chevrons.filter((path) => ChevronAllowed[path] == null)).toEqual([]);
    });

    // #2831: the empty text of a block sits as far from the chip above as from the border below, by one suite rule that
    // reads the rows BlockEmpty draws. The same rows written by hand would sit 14 px under the line and over the border.
    it("draws a block's empty text with BlockEmpty, never an EmptyLine in BlockRows written by hand", () => {
        expect(Scan.emptyRows, "BlockRows that open on an EmptyLine: use BlockEmpty").toEqual([]);
    });

    it("sees an EmptyLine written in BlockRows, straight or in a ternary, and not a list or a loose EmptyLine", () => {
        expect(handWrittenEmpty('<BlockRows>\n    <EmptyLine pad="block" loose>none</EmptyLine>\n</BlockRows>')).toBe(1);
        expect(
            handWrittenEmpty('<BlockRows data-testid="x">{rows.length === 0 ? (<EmptyLine pad="block">none</EmptyLine>) : null}</BlockRows>')
        ).toBe(1);
        expect(handWrittenEmpty("<BlockRows>{rows.map((row) => <Row key={row} />)}</BlockRows>")).toBe(0);
        expect(handWrittenEmpty('<BlockRows><Row />{x ? <EmptyLine pad="block" /> : null}</BlockRows>')).toBe(0);
        expect(handWrittenEmpty('<BlockRows role="listbox">{x ? <EmptyLine pad="lg">none</EmptyLine> : null}</BlockRows>')).toBe(0);
        expect(handWrittenEmpty('<BlockRows><EmptyLine as="p" loose>none</EmptyLine></BlockRows>')).toBe(0);
        expect(handWrittenEmpty('<EmptyLine pad="block">none</EmptyLine>')).toBe(0);
        expect(handWrittenEmpty('<BlockEmpty as="p">none</BlockEmpty>')).toBe(0);
    });
});

describe("the summary's look is the kit's slots (#2641)", () => {
    const Slots = ["top", "gap", "size", "leading", "fg"].map((name) => `--df-block-summary-${name}`);

    it("maps the five slots for MoltenTerm in tokens.css, and defaults them in the kit's stylesheet", () => {
        const tokens = read(`${Shell}/tokens.css`);
        const suite = read(`${Shell}/suite/suite.css`);
        for (const slot of Slots) {
            expect(tokens, slot).toContain(`${slot}:`);
            expect(suite, slot).toContain(`${slot}:`);
        }
    });

    it("reads the summary's size, colour and spacing from the slots only, with no number or colour of its own", () => {
        const suite = read(`${Shell}/suite/suite.css`);
        const surfaces = read(`${Shell}/suite/suite-surfaces.css`);
        const rules = [...suite.matchAll(/\.df-block-summary[^{]*\{([^}]*)\}/g), ...surfaces.matchAll(/\.df-block-summary[^{]*\{([^}]*)\}/g)];
        expect(rules.length).toBeGreaterThanOrEqual(3);
        for (const [, body] of rules) {
            for (const decl of body.split(";").map((d) => d.trim()).filter(Boolean)) {
                const value = decl.split(":").slice(1).join(":");
                expect(/#[0-9a-f]{3,8}\b|rgba?\(|oklch\(|\d+px/i.test(value.replace(/var\([^)]*\)/g, "")), decl).toBe(
                    false
                );
            }
        }
    });
});
