// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

import { Button } from "@/app/element/button";
import { readFileSync } from "fs";
import { forwardRef } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { accentForeground, contrastRatio, mixColor, MoltentermDefaultAccent, parseColor } from "./accent";
import { moltenButtonClasses } from "./molten-button";
import { MoltenButton } from "./suite/button";

// Read from disk: vitest stubs stylesheet imports, ?raw included. The look is the suite kit's (#2639); Wave's Button
// needs a few rules on top, in molten-button.css.
const buttonCss = readFileSync(new URL("./suite/button.css", import.meta.url), "utf8");
const waveBridgeCss = readFileSync(new URL("./molten-button.css", import.meta.url), "utf8");
const shellCss = readFileSync(new URL("./moltenterm-shell.css", import.meta.url), "utf8");

type Recipe = { pct: number; base: string };
type Rgb = ReturnType<typeof parseColor>;

// The declarations of one rule of molten-button.css, e.g. ".molten-btn".
function block(selector: string): string {
    const m = new RegExp(`\\n${selector.replace(/[.-]/g, "\\$&")} \\{([^}]*)\\}`).exec(buttonCss);
    return m?.[1] ?? "";
}

function cssValue(selector: string, prop: string): string {
    return new RegExp(`${prop}:\\s*([^;]+);`).exec(block(selector))?.[1].trim();
}

function readHighlights(selector: string): Record<string, Recipe> {
    const recipes: Record<string, Recipe> = {};
    const re = /(--molten-hi-\d):\s*color-mix\(in srgb, var\(--molten-base\) (\d+)%, (rgb\([^)]*\))\);/g;
    for (const m of block(selector).matchAll(re)) {
        recipes[m[1]] = { pct: Number(m[2]), base: m[3] };
    }
    return recipes;
}

const tokensCss = readFileSync(new URL("./tokens.css", import.meta.url), "utf8");

// A state token (FR-SHELL-116) is a hex value of tokens.css.
function shellToken(token: string): Rgb {
    return parseColor(new RegExp(`${token}:\\s*(#[0-9a-f]{6});`).exec(tokensCss)?.[1]);
}

// The action tokens (#1319) are hex values.
function actionToken(token: string): Rgb {
    return parseColor(new RegExp(`${token}: (#[0-9a-f]{6});`).exec(shellCss)?.[1]);
}

// The --mt-* token an app maps a kit slot onto, in tokens.css (`--df-btn-warning: var(--mt-state-warning);`).
function mappedToken(slot: string): string {
    return new RegExp(`${slot}:\\s*var\\((--mt-[a-z0-9-]+)\\);`).exec(tokensCss)?.[1];
}

// A variant's --molten-base: a slot of the kit, mapped onto a semantic token.
function variantBase(selector: string): Rgb {
    const slot = /^var\((--df-[a-z-]+)\)$/.exec(cssValue(selector, "--molten-base"))?.[1];
    return shellToken(mappedToken(slot));
}

const Highlights = readHighlights(".molten-btn");

// Every colour a molten button's text sits on: the rest colour and each wave highlight.
function surfaces(rgb: Rgb, highlights: Record<string, Recipe>) {
    return [
        { name: "rest", rgb },
        ...Object.entries(highlights).map(([name, r]) => ({ name, rgb: mixColor(rgb, parseColor(r.base), r.pct) })),
    ];
}

describe("molten button contrast (NFR-SHELL-003)", () => {
    it("reads both wave highlights from molten-button.css", () => {
        expect(Object.keys(Highlights).sort()).toEqual(["--molten-hi-1", "--molten-hi-2"]);
    });

    // The primary is the fixed action colour (#1319): one check holds for every workspace.
    describe("primary on the action colour", () => {
        const base = actionToken("--mt-action");
        const fg = actionToken("--mt-action-fg");

        it("fills with the action and writes in its text colour, never the workspace colour", () => {
            expect(cssValue(".molten-btn", "--molten-base")).toBe("var(--df-btn-fill)");
            expect(cssValue(".molten-btn", "--molten-fg")).toBe("var(--df-btn-fill-fg)");
            expect(mappedToken("--df-btn-fill")).toBe("--mt-action");
            expect(mappedToken("--df-btn-fill-fg")).toBe("--mt-action-fg");
            expect(base).toEqual(parseColor(MoltentermDefaultAccent));
            expect(buttonCss).not.toContain("--mt-place");
        });

        it("reads only the kit's slots: no app variable in the kit's sheet", () => {
            expect(/var\(--mt-|--mt-[\w-]+:/.test(buttonCss)).toBe(false);
        });

        it.each(surfaces(base, Highlights).map((s) => [s.name, s.rgb]))(
            "keeps the text at 4.5:1 over %s",
            (_name, rgb) => {
                expect(contrastRatio(rgb, fg)).toBeGreaterThanOrEqual(4.5);
            }
        );

        it("draws its focus ring in the fixed --mt-focus", () => {
            expect(buttonCss).toMatch(/\.molten-btn:focus-visible,[^{]*\{\s*outline: 2px solid var\(--df-btn-focus\);/);
            expect(mappedToken("--df-btn-focus")).toBe("--mt-focus");
        });
    });

    describe.each([[".molten-btn-warning", "#000000"]])("%s", (selector, wantFg) => {
        const base = variantBase(selector);
        // The text colour is a token (FR-SHELL-119): read its value in tokens.css.
        const fgToken = mappedToken(/^var\((--[a-z0-9-]+)\)$/.exec(cssValue(selector, "--molten-fg"))?.[1]);
        const fg = new RegExp(`${fgToken}:\\s*(#[0-9a-f]{6});`).exec(tokensCss)?.[1];
        const highlights = { ...Highlights, ...readHighlights(selector) };

        it("declares the readable text colour of its fill", () => {
            expect(base).not.toBeNull();
            expect(fg).toBe(wantFg);
            expect(accentForeground(base)).toBe(wantFg);
        });

        it.each(surfaces(base, highlights).map((s) => [s.name, s.rgb]))(
            "keeps the text at 4.5:1 over %s",
            (_name, rgb) => {
                expect(contrastRatio(rgb, parseColor(fg))).toBeGreaterThanOrEqual(4.5);
            }
        );
    });

    it("makes a destructive button calm: ember line, blocked text, no fill and no wave (FR-SHELL-116)", () => {
        const rest = block(".molten-btn.molten-btn-destructive");
        expect(rest).toMatch(/background-color:\s*transparent;/);
        expect(rest).toMatch(/box-shadow:\s*inset 0 0 0 1px var\(--df-btn-danger\);/);
        expect(rest).toMatch(/--molten-fg:\s*var\(--df-btn-danger-text\);/);
        expect(mappedToken("--df-btn-danger")).toBe("--mt-state-blocked");
        expect(mappedToken("--df-btn-danger-text")).toBe("--mt-state-blocked-text");
        expect(block(".molten-btn.molten-btn-destructive > .molten-btn-wave")).toMatch(/display:\s*none;/);
    });

    it("never uses Wave's green button colours", () => {
        expect(buttonCss).not.toMatch(/button-green/);
    });
});

// Every rule for a selector in a sheet, the layered (indented) ones included.
function rules(selector: string, css = buttonCss): string[] {
    const re = new RegExp(`\\n\\s*${selector.replace(/[.\-:()[\]]/g, "\\$&")} \\{([^}]*)\\}`, "g");
    return [...css.matchAll(re)].map((m) => m[1]);
}

describe("secondary button (#744)", () => {
    // The kit's, in its slots; Wave's grey solid button maps to the same look in the app's tokens.
    const rest: [string, string, string, string, string, string][] = [
        [".molten-btn-secondary", buttonCss, "--df-line", "--df-text", "--df-surface", "--df-text"],
        [
            ".wave-button.molten-btn-secondary.solid",
            waveBridgeCss,
            "--mt-line-2",
            "--mt-text-main",
            "--mt-surface-2",
            "--mt-neutral-line",
        ],
    ];

    it.each(rest)("%s keeps a visible line and the main text at rest", (selector, css, line, text) => {
        const [decls] = rules(selector, css);
        expect(decls).toMatch(new RegExp(`border:\\s*1px solid var\\(${line}\\);`));
        expect(decls).toMatch(new RegExp(`color:\\s*var\\(${text}\\);`));
        expect(decls).not.toMatch(/border-color:\s*transparent/);
    });

    it.each(rest)("%s changes its fill and line on hover", (selector, css, _line, _text, surface, neutral) => {
        const notDisabled = css === buttonCss ? ':not(:disabled, [aria-disabled="true"])' : ":not(:disabled)";
        const [hover] = rules(`${selector}:hover${notDisabled}`, css);
        expect(hover).toMatch(new RegExp(`background-color:\\s*var\\(${surface}\\);`));
        expect(hover).toMatch(
            new RegExp(`border-color:\\s*color-mix\\(in srgb, var\\(${neutral}\\) \\d+%, transparent\\);`)
        );
    });
});

describe("MoltenButton (#2639)", () => {
    it("renders each variant on the molten classes, the wave only on the two molten fills", () => {
        const wave = '<i class="molten-btn-wave" aria-hidden="true"></i>';
        expect(renderToStaticMarkup(<MoltenButton variant="primary">Go</MoltenButton>)).toBe(
            `<button class="molten-btn molten-btn-md">Go${wave}</button>`
        );
        expect(renderToStaticMarkup(<MoltenButton variant="warning">Go</MoltenButton>)).toBe(
            `<button class="molten-btn molten-btn-warning molten-btn-md">Go${wave}</button>`
        );
        expect(renderToStaticMarkup(<MoltenButton variant="destructive">Go</MoltenButton>)).toBe(
            '<button class="molten-btn molten-btn-destructive molten-btn-md">Go</button>'
        );
        expect(renderToStaticMarkup(<MoltenButton>Go</MoltenButton>)).toBe(
            '<button class="molten-btn-secondary molten-btn-md">Go</button>'
        );
        expect(renderToStaticMarkup(<MoltenButton variant="ghost" size="sm" />)).toBe(
            '<button class="molten-btn-ghost molten-btn-sm"></button>'
        );
        expect(renderToStaticMarkup(<MoltenButton variant="link" tone="accent" />)).toBe(
            '<button class="molten-btn-link molten-btn-md molten-tone-accent"></button>'
        );
        expect(renderToStaticMarkup(<MoltenButton variant="icon" aria-label="Close" />)).toBe(
            '<button class="molten-btn-icon molten-btn-md" aria-label="Close"></button>'
        );
    });

    it("holds the look of the hover on a button that stands for something on or open", () => {
        expect(renderToStaticMarkup(<MoltenButton variant="ghost" size="sm" active aria-pressed="true" />)).toBe(
            '<button class="molten-btn-ghost molten-btn-sm molten-btn-active" aria-pressed="true"></button>'
        );
        expect(buttonCss).toMatch(/\.molten-btn-ghost\.molten-btn-active,\s*\.molten-btn-icon\.molten-btn-active \{/);
    });

    it("keeps the caller's layout classes after its own and passes the button's attributes through", () => {
        const html = renderToStaticMarkup(
            <MoltenButton variant="secondary" size="sm" className="shrink-0 px-3" type="submit" disabled>
                Save
            </MoltenButton>
        );
        expect(html).toBe(
            '<button class="molten-btn-secondary molten-btn-sm shrink-0 px-3" type="submit" disabled="">Save</button>'
        );
    });

    it("sizes the buttons from the kit's slots, in a layer a utility still wins over", () => {
        const sizes = rules(".molten-btn-md:not(.molten-btn-link, .molten-btn-icon)")[0];
        expect(sizes).toMatch(/padding:\s*var\(--df-btn-pad-y-md\) var\(--df-btn-pad-x-md\);/);
        expect(sizes).toMatch(/border-radius:\s*var\(--df-btn-radius-md\);/);
        expect(buttonCss).toMatch(/@layer components \{[\s\S]*\.molten-btn-md:not/);
    });
});

describe("moltenButtonClasses", () => {
    it.each([
        ["", "primary", "molten-btn solid", true],
        ["font-[600]", "primary", "molten-btn solid font-[600]", true],
        ["green", "primary", "molten-btn solid", true],
        ["solid green bold", "primary", "molten-btn solid bold", true],
        ["red", "destructive", "molten-btn molten-btn-destructive solid", false],
        ["yellow rounded-[4px]", "warning", "molten-btn molten-btn-warning solid rounded-[4px]", true],
        ["grey", "secondary", "molten-btn-secondary grey solid", false],
        [
            "workspace-switcher-button grey",
            "secondary",
            "molten-btn-secondary grey solid workspace-switcher-button",
            false,
        ],
        ["outlined green font-[600]", "outline", "molten-btn-outline molten-tone-accent outlined font-[600]", false],
        ["outlined grey", "outline", "molten-btn-outline grey outlined", false],
        ["py-[4px] red outlined", "outline", "molten-btn-outline red py-[4px] outlined", false],
        ["ghost emoji-button", "ghost", "molten-btn-ghost molten-tone-accent ghost emoji-button", false],
        ["ghost grey close", "ghost", "molten-btn-ghost grey ghost close", false],
        ["ghost red text-[12px] bold", "ghost", "molten-btn-ghost red ghost text-[12px] bold", false],
    ])("maps %j to %s", (className, variant, classes, wave) => {
        const style = moltenButtonClasses(className);
        expect(style).toEqual({ variant, className: classes, wave });
    });

    it("matches whole class names: an icon's fa-solid is not a category", () => {
        expect(moltenButtonClasses("outlined grey fa-xmark fa-solid").variant).toBe("outline");
        expect(moltenButtonClasses("fa-xmark fa-solid").variant).toBe("primary");
    });

    it("never renders Wave's green class", () => {
        for (const className of ["", "green", "outlined green", "ghost green", "solid green"]) {
            expect(moltenButtonClasses(className).className.split(" ")).not.toContain("green");
        }
    });
});

describe("Button", () => {
    it("renders a molten primary with its wave layer after the content, without wrapping it", () => {
        const html = renderToStaticMarkup(
            <Button>
                <i className="fa fa-solid fa-check" />
                Continue
            </Button>
        );
        expect(html).toBe(
            '<button tabindex="0" class="wave-button molten-btn solid"><i class="fa fa-solid fa-check"></i>Continue' +
                '<i class="molten-btn-wave" aria-hidden="true"></i></button>'
        );
    });

    it("gives a destructive button no wave (FR-SHELL-116, decision 9)", () => {
        const html = renderToStaticMarkup(<Button className="red">Remove</Button>);
        expect(html).toContain('class="wave-button molten-btn molten-btn-destructive solid"');
        expect(html).not.toContain("molten-btn-wave");
    });

    it("keeps calm variants and icon-only buttons free of the wave", () => {
        expect(renderToStaticMarkup(<Button className="ghost grey close" />)).toBe(
            '<button tabindex="0" class="wave-button molten-btn-ghost grey ghost close"></button>'
        );
        expect(renderToStaticMarkup(<Button className="outlined grey fa-xmark fa-solid" />)).not.toContain(
            "molten-btn-wave"
        );
    });

    it("passes a component's children through untouched", () => {
        const Slot = forwardRef<HTMLSpanElement, { className?: string; children?: React.ReactNode }>(
            ({ className, children }, ref) => (
                <span ref={ref} className={className} data-count={Array.isArray(children) ? children.length : 1}>
                    {children}
                </span>
            )
        );
        Slot.displayName = "Slot";
        const html = renderToStaticMarkup(<Button as={Slot}>Open</Button>);
        expect(html).toBe('<span class="wave-button molten-btn solid" data-count="1">Open</span>');
    });

    it("renders a molten div when asked for one", () => {
        expect(renderToStaticMarkup(<Button as="div">Go</Button>)).toContain("molten-btn-wave");
    });
});
