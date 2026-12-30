// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The design tokens' lint (FR-SHELL-044 AC1, DS-SHELL-077, TC-SHELL-093): MoltenTerm-owned CSS, TSX and TS write font
// sizes, weights, radii, icon sizes and transition durations only through the tokens of tokens.css, and no hex colour
// outside the token definitions on :root (FR-SHELL-119). Since #2647 they write no other raw colour either: no
// rgb(), rgba(), hsl() or hsla() literal, no bare white or black (a mix end, a fallback), no Tailwind white or black
// with an alpha (bg-white/5, bg-black/30: bg-veil/5 and bg-sink/30 turn around in the light theme), and no literal
// font weight in CSS or in a style (var(--mt-weight-*)). A token definition in a theme scope (:root, .mt-light,
// .df-light) may hold a colour; a mask holds coverage, not a colour. Each finding names the file, the line and the
// literal. token-lint.test.ts runs it over frontend/moltenterm-shell and frontend/moltenterm-onboarding.

export type TokenFinding = { file: string; line: number; literal: string; rule: string };

export const OwnedFrontendDirs = ["moltenterm-shell", "moltenterm-onboarding"];

const Durations = new Set(["120", "180", "240"]);
// The two radii (FR-SHELL-118): rounded-4 is --mt-radius-control, rounded-6 --mt-radius-panel.
const Radii = new Set(["4", "6"]);
// A hex colour (FR-SHELL-119): #rgb, #rgba, #rrggbb or #rrggbbaa, not part of a longer word.
const HexRe = /(?<![\w&#])#(?:[0-9a-fA-F]{8}|[0-9a-fA-F]{6}|[0-9a-fA-F]{3,4})(?![\w-])/g;
const TwSizeNames = "xxs|xs|sm|base|lg|xl|[2-9]xl|title|default";
const TwRadiusSides = "t|b|l|r|tl|tr|bl|br|s|e|ss|se|es|ee";
const TwRadiusNames = "xs|sm|md|lg|xl|[2-4]xl";
// A Tailwind utility with any variants (hover:, md:, group-hover/x:) and an optional ! on either side.
const Variants = String.raw`(?<![\w\-\[/])(?:[\w\-\[\]/&>=*:.]+:)?!?`;
const End = String.raw`!?(?![\w\-\[/])`;

// A colour written as a function with its numbers in it. rgb(var(--x) / 50%), hsla(${hue}, …) and a regular expression
// that reads such a function are not literals.
const ColourFnRe = /(?<![A-Za-z\d-])(?:rgba?|hsla?|hwb|lab|lch|oklab|oklch)\(\s*[-+]?[\d.]/g;
const TwColourProps =
    "bg|text|border|ring|ring-offset|from|to|via|fill|stroke|outline|divide|shadow|decoration|caret|accent|placeholder";

const RawEndRule = "bare white or black (use --mt-white, --mt-black, the veil or the sink)";

type TsRule = { rule: string; re: RegExp; bad?: (m: RegExpExecArray) => boolean; colour?: boolean };

const TsRules: TsRule[] = [
    { rule: "font size off the type scale", re: new RegExp(`${Variants}text-\\[\\d*\\.?\\d+(?:px|rem|em)\\]${End}`, "g") },
    { rule: "font size off the type scale", re: new RegExp(`${Variants}text-(?:${TwSizeNames})${End}`, "g") },
    { rule: "font weight off the scale", re: new RegExp(`${Variants}font-(?:thin|extralight|light|bold|extrabold|black)${End}`, "g") },
    // font-medium and font-semibold read the theme's weights: an arbitrary number is a literal weight.
    { rule: "font weight off the scale", re: new RegExp(`${Variants}font-\\[(\\d+)\\]${End}`, "g") },
    {
        rule: "radius off the scale",
        re: new RegExp(`${Variants}rounded(?:-(?:${TwRadiusSides}))?(?:-(?:${TwRadiusNames}|\\[[^\\]]*\\]))?${End}`, "g"),
    },
    {
        rule: "radius off the scale",
        re: new RegExp(`${Variants}rounded(?:-(?:${TwRadiusSides}))?-(\\d+)${End}`, "g"),
        bad: (m) => !Radii.has(m[1]),
    },
    {
        rule: "transition duration off the scale",
        re: new RegExp(`${Variants}duration-(\\d+|\\[[^\\]]*\\])${End}`, "g"),
        bad: (m) => !Durations.has(m[1]),
    },
    { rule: "easing other than ease-mt", re: new RegExp(`${Variants}ease-(?:in|out|in-out|linear)${End}`, "g") },
    {
        rule: "inline font size or radius",
        re: /\b(?:fontSize|borderRadius)\s*:\s*(?:\d|["'`][^"'`]*\d(?:px|rem|em))/g,
    },
    { rule: "literal font weight (use var(--mt-weight-*))", re: /\bfontWeight\s*:\s*["'`]?(?:\d+|normal|bold|bolder|lighter)/g },
    {
        rule: "white or black with an alpha (use bg-veil/N, bg-sink/N: they follow the theme)",
        re: new RegExp(`${Variants}(?:${TwColourProps})-(?:white|black)/(?:\\d+|\\[[^\\]]+\\])${End}`, "g"),
    },
    { rule: "rgb(), rgba() or hsl() literal (use a token)", re: ColourFnRe, colour: true },
];

function lineOf(src: string, index: number): number {
    let line = 1;
    for (let i = 0; i < index; i++) {
        if (src.charCodeAt(i) === 10) {
            line++;
        }
    }
    return line;
}

// Comments are blanked (newlines kept, so line numbers hold): a comment may name a utility it explains.
export function stripTsComments(src: string): string {
    return src
        .replace(/\/\*[\s\S]*?\*\//g, (c) => c.replace(/[^\n]/g, " "))
        .replace(/(^|[^:"'`\\])\/\/[^\n]*/g, (c, pre: string) => pre + " ".repeat(c.length - pre.length));
}

export function stripCssComments(src: string): string {
    return src.replace(/\/\*[\s\S]*?\*\//g, (c) => c.replace(/[^\n]/g, " "));
}

const TransitionUtility = /(?<![\w\-[])(?:[\w\-[\]/&>=*:.]+:)?transition(?:-(?!none\b)[\w[\],-]+)?(?![\w\-[])/;
const TokenDuration = /(?<![\w\-[])(?:[\w\-[\]/&>=*:.]+:)?duration-(?:120|180|240)(?![\w\-[])/;

// Files whose hex values are data, not the interface's look (FR-SHELL-119): the colours a developer can give a
// workspace, the colour arithmetic that picks black or white text over one, and the ANSI palette of the CI log pane,
// which renders a program's own colours. Each one is listed with its reason; nothing else may hold a hex.
export const ColourDataFiles: Record<string, string> = {
    "moltenterm-shell/workspace-colour.ts": "the workspace colour palette a developer picks from",
    "moltenterm-shell/accent.ts": "the default workspace colour and the black or white text computed over a workspace colour",
    "moltenterm-shell/window-texture.ts": "the black or white ink a texture tile is drawn with",
    "moltenterm-shell/mission/ci-model.ts": "the ANSI palette of a CI log's own colour codes",
    "moltenterm-shell/brainstorm/brainstorm-scene-model.ts":
        "the colours of Brokk's thought in 3D: WebGL reads no CSS token, and its plates take the same table (#2246)",
    "moltenterm-shell/brainstorm/brainstorm-scene.ts":
        "the canvas gradient of the forge glow in Brokk's 3D scene: a canvas reads no CSS token (#2246)",
    "moltenterm-shell/conversation/pour/pour-colours.ts":
        "the lava and the steam of a change of look: a lit scene painted on a canvas, which reads no CSS token (#3171)",
    "moltenterm-onboarding/onboarding-project-model.ts": "the workspace colours offered at onboarding",
};

// The few colours a stylesheet may write outside a token definition, each with its reason: a colour literal that is read
// by something other than the cascade, or the dark fallback of a token only the light theme defines. A new entry needs
// a reason as good as these.
export const ColourExceptions: { file: string; literal: string; reason: string }[] = [
    {
        file: "moltenterm-shell/suite/button.css",
        literal: "rgb(255, 246, 222)",
        reason: "the molten button's first highlight: its contrast test (molten-button.test.tsx) resolves this literal",
    },
    {
        file: "moltenterm-shell/suite/button.css",
        literal: "rgb(255, 222, 140)",
        reason: "the molten button's second highlight: its contrast test (molten-button.test.tsx) resolves this literal",
    },
    {
        file: "moltenterm-shell/view360/view360.css",
        literal: "rgb(20, 20, 20)",
        reason: "the dark fallback of --mt-iron, a token only the light theme defines: the dark theme draws what it drew",
    },
    {
        file: "moltenterm-shell/library/library.css",
        literal: "rgb(20 17 16)",
        reason: "the dark fallback of --mt-iron, a token only the light theme defines: the dark theme draws what it drew",
    },
];

function isException(file: string, literal: string): boolean {
    const name = file.split("\\").join("/");
    return ColourExceptions.some((e) => e.file === name && literal.includes(e.literal));
}

// In a string, a hex is a colour when it has a letter or six or eight digits, or sits in a Tailwind arbitrary value
// (text-[#333]): "#1107" or "[#490]" is a ticket number.
function isHexColour(hex: string, before: string): boolean {
    return /[a-fA-F]/.test(hex) || hex.length === 7 || hex.length === 9 || /-\[$/.test(before);
}

function tsHexFindings(file: string, src: string): TokenFinding[] {
    if (ColourDataFiles[file.split("\\").join("/")] != null) {
        return [];
    }
    const findings: TokenFinding[] = [];
    const literals = /"((?:[^"\\\n]|\\.)*)"|'((?:[^'\\\n]|\\.)*)'|`((?:[^`\\]|\\.)*)`/g;
    for (let m = literals.exec(src); m != null; m = literals.exec(src)) {
        const text = m[1] ?? m[2] ?? m[3];
        const start = m.index + 1;
        HexRe.lastIndex = 0;
        for (let h = HexRe.exec(text); h != null; h = HexRe.exec(text)) {
            if (!isHexColour(h[0], text.slice(Math.max(0, h.index - 2), h.index))) {
                continue;
            }
            findings.push({ file, line: lineOf(src, start + h.index), literal: h[0], rule: "hard-coded colour (use a token)" });
        }
    }
    return findings;
}

// The arguments of each color-mix( ) call, with the index of the first one.
function colorMixCalls(text: string): { args: string; index: number }[] {
    const calls: { args: string; index: number }[] = [];
    const start = /color-mix\(/g;
    for (let m = start.exec(text); m != null; m = start.exec(text)) {
        let depth = 1;
        let i = m.index + m[0].length;
        for (; i < text.length && depth > 0; i++) {
            depth += text[i] === "(" ? 1 : text[i] === ")" ? -1 : 0;
        }
        calls.push({ args: text.slice(m.index + m[0].length, i - 1), index: m.index + m[0].length });
    }
    return calls;
}

// A colour mixed towards bare white or black: color-mix(in srgb, var(--x) 70%, black). In a string of Tailwind classes
// the spaces are underscores.
function rawMixEnds(text: string): { literal: string; index: number }[] {
    const ends: { literal: string; index: number }[] = [];
    for (const { args, index } of colorMixCalls(text)) {
        let at = 0;
        for (const part of splitTop(args, /,/)) {
            const offset = args.indexOf(part, at);
            at = offset + part.length;
            if (/^(?:(?:white|black)(?:[\s_]+[\d.]+%)?|[\d.]+%[\s_]+(?:white|black))$/.test(part)) {
                ends.push({ literal: `color-mix(…, ${part})`, index: index + offset });
            }
        }
    }
    return ends;
}

const SurfaceMixRule = "a theme surface mixed with --mt-black or --mt-white (use the sink or the veil)";
const ThemeSurfaceVar = /var\(\s*--(?:color-background|mt-surface-\d|block-bg-color)\b/;
const FixedEndVar = /var\(\s*--mt-(?:black|white)\s*\)/;

// A theme surface darkened or lightened with --mt-black or --mt-white: those stay the same in every theme, so the mix
// turns mid-grey in the other one (#2734). The sink and the veil turn around with the theme. A tint mixed towards white
// or black (a colour, not a surface) is fine.
function surfaceFixedMixes(text: string): { literal: string; index: number }[] {
    return colorMixCalls(text)
        .filter(({ args }) => ThemeSurfaceVar.test(args) && FixedEndVar.test(args))
        .map(({ args, index }) => ({ literal: `color-mix(${args})`, index }));
}

export function lintTs(file: string, source: string): TokenFinding[] {
    const src = stripTsComments(source);
    const colourData = ColourDataFiles[file.split("\\").join("/")] != null;
    const findings: TokenFinding[] = tsHexFindings(file, src);
    if (!colourData) {
        for (const { literal, index } of rawMixEnds(src)) {
            findings.push({ file, line: lineOf(src, index), literal, rule: RawEndRule });
        }
        for (const { literal, index } of surfaceFixedMixes(src)) {
            findings.push({ file, line: lineOf(src, index), literal, rule: SurfaceMixRule });
        }
    }
    for (const { rule, re, bad, colour } of TsRules) {
        if (colour && colourData) {
            continue;
        }
        re.lastIndex = 0;
        for (let m = re.exec(src); m != null; m = re.exec(src)) {
            if (bad != null && !bad(m)) {
                continue;
            }
            const literal = colour ? /^[^(]*\([^)]*\)?/.exec(src.slice(m.index))[0] : m[0];
            findings.push({ file, line: lineOf(src, m.index), literal, rule });
        }
    }
    // A Tailwind transition takes a token duration in the same class string: its default is 150 ms.
    const literals = /"((?:[^"\\\n]|\\.)*)"|'((?:[^'\\\n]|\\.)*)'|`((?:[^`\\]|\\.)*)`/g;
    for (let m = literals.exec(src); m != null; m = literals.exec(src)) {
        const text = m[1] ?? m[2] ?? m[3];
        const t = TransitionUtility.exec(text);
        if (t != null && /\s/.test(text.trim()) && !TokenDuration.test(text)) {
            findings.push({ file, line: lineOf(src, m.index), literal: t[0], rule: "transition without a token duration" });
        }
    }
    return findings;
}

type Decl = { prop: string; value: string; index: number };

function cssDeclarations(src: string): Decl[] {
    const decls: Decl[] = [];
    const re = /([{;]\s*)([-\w]+)\s*:\s*([^;{}]+)(?=[;}])/g;
    for (let m = re.exec(src); m != null; m = re.exec(src)) {
        decls.push({ prop: m[2].toLowerCase(), value: m[3].trim(), index: m.index + m[1].length });
    }
    return decls;
}

// Splits on a separator outside parentheses.
function splitTop(value: string, sep: RegExp): string[] {
    const parts: string[] = [];
    let depth = 0;
    let cur = "";
    for (const ch of value) {
        if (ch === "(") depth++;
        if (ch === ")") depth--;
        if (depth === 0 && sep.test(ch)) {
            parts.push(cur);
            cur = "";
            continue;
        }
        cur += ch;
    }
    parts.push(cur);
    return parts.map((p) => p.trim()).filter((p) => p !== "");
}

const TimeRe = /^-?\d*\.?\d+m?s$/;

// The DiamondForge suite kit (suite/suite.css, #658) reads its own --df-* slots, which tokens.css maps onto the
// --mt-* scale: a kit size, weight or duration is a token too.
function badFontSize(value: string): boolean {
    return !/^(?:var\(--mt-(?:text|icon)-\d+\)|var\(--df-(?:(?:btn-)?text-[a-z-]+|block-summary-size)\)|inherit|initial|unset|100%|1em)(?:\s*!important)?$/.test(
        value
    );
}

// A weight is a token (#2647): the number 600 and the word bold are literals, normal is --mt-weight-regular.
function badWeight(value: string): boolean {
    const v = value.replace(/\s*!important$/, "");
    return !/^(?:inherit|initial|unset|var\(--(?:mt|df)-weight-[a-z]+\))$/.test(v);
}

const TokenDurationVar = /^var\(--(?:mt|df)-duration-/;

// A radius reads the two tokens, the suite kit's slots (which tokens.css maps onto the control radius, the tile's and the
// button's medium size onto the panel radius, #2625, #2639) or the panel radius Wave's blocks read; any other variable could hold a third value.
// The speech bubble's own radius is the one named exception (#2941).
const RadiusVar =
    /^var\(--(?:mt-radius-(?:control|panel|bubble)|radius-[46]|df-radius-(?:sm|md|lg|panel)|df-btn-radius-(?:sm|md)|df-tile-radius|mt-panel-radius|block-border-radius|modal-border-radius)\b/;

function badRadius(value: string): string {
    const v = value.replace(/\s*!important$/, "");
    for (const part of splitTop(v, /[\s/]/)) {
        if (RadiusVar.test(part) || part === "0" || /%$/.test(part) || /^(?:inherit|initial|unset)$/.test(part)) {
            continue;
        }
        const px = /^(\d*\.?\d+)px$/.exec(part);
        if (px != null && parseFloat(px[1]) >= 999) {
            continue;
        }
        return part;
    }
    return null;
}

// The duration of each transition: the first time of each comma-separated item (the second is its delay).
function badDurations(value: string): string[] {
    const bad: string[] = [];
    for (const item of splitTop(value, /,/)) {
        if (/^(?:none|inherit|initial|unset)(?:\s*!important)?$/.test(item)) {
            continue;
        }
        const duration = splitTop(item, /\s/).find((tok) => TimeRe.test(tok) || TokenDurationVar.test(tok));
        if (duration == null || TokenDurationVar.test(duration) || /^0m?s$/.test(duration)) {
            continue;
        }
        bad.push(duration);
    }
    return bad;
}

// The token definitions: custom properties declared on a theme scope, where tokens.css, moltenterm-shell.css and the
// suite kit define them (the root, and the suite's light mapping under :where(.df-light, …)). A custom property on any
// other selector is a colour hard-coded under a local name.
const TokenRootSelector = /^(?::root\b|:where\(:root\)|:where\(\.df-light)/;

// A mask reads only the alpha of its gradient, so #fff, #000, black or rgb(0 0 0 / 50%) there is coverage, not a colour.
const MaskProps = /^(?:-webkit-)?mask(?:-image)?$/;

// A value with its strings and its urls blanked (a data URI draws with its own fill, and content is text).
function bareValue(value: string): string {
    return value.replace(/"[^"]*"|'[^']*'|url\([^)]*\)/g, (s) => " ".repeat(s.length));
}

const RawKeywordRe = /(?<![\w-])(?:white|black)(?![\w-])/g;

// The selector of the rule each declaration sits in, by the declaration's index.
function ruleSelectors(src: string): { start: number; end: number; selector: string }[] {
    const rules: { start: number; end: number; selector: string }[] = [];
    const re = /([^{};]*)\{([^{}]*)\}/g;
    for (let m = re.exec(src); m != null; m = re.exec(src)) {
        const open = m.index + m[1].length;
        rules.push({ start: open, end: m.index + m[0].length, selector: m[1].trim() });
    }
    return rules;
}

// A colour written in a declaration outside a token definition: a hex, a colour function with its numbers, a bare white or
// black (a mix end, a fallback).
function colourFindings(file: string, src: string): TokenFinding[] {
    const findings: TokenFinding[] = [];
    const rules = ruleSelectors(src);
    for (const d of cssDeclarations(src)) {
        if (d.prop.startsWith("--")) {
            const rule = rules.find((r) => d.index > r.start && d.index < r.end);
            if (rule != null && TokenRootSelector.test(rule.selector)) {
                continue;
            }
        }
        if (MaskProps.test(d.prop)) {
            continue;
        }
        const found: { literal: string; rule: string }[] = [];
        HexRe.lastIndex = 0;
        for (let m = HexRe.exec(d.value); m != null; m = HexRe.exec(d.value)) {
            found.push({ literal: m[0], rule: "hard-coded colour (use a token)" });
        }
        const value = bareValue(d.value);
        ColourFnRe.lastIndex = 0;
        for (let m = ColourFnRe.exec(value); m != null; m = ColourFnRe.exec(value)) {
            const call = /^[^(]*\([^)]*\)?/.exec(value.slice(m.index))[0];
            found.push({ literal: call, rule: "rgb(), rgba() or hsl() literal (use a token)" });
        }
        RawKeywordRe.lastIndex = 0;
        for (let m = RawKeywordRe.exec(value); m != null; m = RawKeywordRe.exec(value)) {
            found.push({ literal: m[0], rule: RawEndRule });
        }
        for (const { literal, rule } of found) {
            if (isException(file, literal)) {
                continue;
            }
            findings.push({ file, line: lineOf(src, d.index), literal: `${d.prop}: ${literal}`, rule });
        }
    }
    return findings;
}

export function lintCss(file: string, source: string): TokenFinding[] {
    const src = stripCssComments(source);
    const findings: TokenFinding[] = colourFindings(file, src);
    for (const { literal, index } of surfaceFixedMixes(src)) {
        findings.push({ file, line: lineOf(src, index), literal, rule: SurfaceMixRule });
    }
    const add = (d: Decl, literal: string, rule: string) =>
        findings.push({ file, line: lineOf(src, d.index), literal: `${d.prop}: ${literal}`, rule });
    for (const d of cssDeclarations(src)) {
        if (d.prop.startsWith("--")) {
            continue;
        }
        if (d.prop === "font-size" && badFontSize(d.value)) {
            add(d, d.value, "font size off the type scale");
        } else if (d.prop === "font" && /\d(?:px|rem|em)\b/.test(d.value)) {
            add(d, d.value, "font size off the type scale");
        } else if (d.prop === "font-weight" && badWeight(d.value)) {
            add(d, d.value, "literal font weight (use var(--mt-weight-*))");
        } else if (/(?:^|-)radius$/.test(d.prop)) {
            const bad = badRadius(d.value);
            if (bad != null) {
                add(d, bad, "radius off the scale");
            }
        } else if (d.prop === "transition" || d.prop === "transition-duration") {
            for (const bad of badDurations(d.value)) {
                add(d, bad, "transition duration off the scale");
            }
        }
    }
    return findings;
}

export function lintFile(file: string, source: string): TokenFinding[] {
    if (/\.css$/.test(file)) {
        return lintCss(file, source);
    }
    if (/\.tsx?$/.test(file)) {
        return lintTs(file, source);
    }
    return [];
}

export function formatFinding(f: TokenFinding): string {
    return `${f.file}:${f.line}: ${f.literal} (${f.rule})`;
}
