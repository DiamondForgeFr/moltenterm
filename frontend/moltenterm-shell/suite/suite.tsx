// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// DiamondForge suite kit (#658): plain React over suite.css, with no app import and no Tailwind class, so the folder
// moves as is into the shared UI kit. Text comes from the caller (each app owns its translations); icons are
// components, the suite's Lucide set (suite-icons.ts).

import { Check } from "lucide-react";
import { useId, useLayoutEffect, useRef } from "react";
import "./suite.css";

export type SuiteIcon = React.ComponentType<{ className?: string; strokeWidth?: number; "aria-hidden"?: boolean }>;

export function joinClasses(...parts: (string | false | null | undefined)[]): string {
    return parts.filter(Boolean).join(" ");
}

// The turning light of a highlighted frame. The frame must be positioned and rounded; `on` lights it (or .df-glow-on
// on the frame).
export function GlowRing({ on }: { on?: boolean }) {
    return <span className="df-glow" data-on={on ? "" : undefined} aria-hidden />;
}

// One tab of a block's line (#2416, #2629): it sits in the bar on the right of the line. mark is a small state shape
// drawn before the name (a dot); it never carries a state alone, so the caller gives the tab a title that says it.
export type SuiteTab = { value: string; label: string; mark?: React.ReactNode; title?: string };

// Tabs in the block's bar (#2629), beside its label. The chosen tab has the bar's button fill and no liseré; "more" is
// one more button at the end, for the tabs that do not fit.
export type SuiteTabs = {
    label: string;
    // The id of the panel the tabs switch: a tab's own id is `${panelId}-tab-${value}` (suiteTabId), for the panel's
    // aria-labelledby.
    panelId?: string;
    tabs: SuiteTab[];
    selected: string;
    onSelect: (value: string) => void;
    more?: { label: string; title?: string; onOpen: (e: React.MouseEvent<HTMLButtonElement>) => void };
};

export type SectionBlockProps = Omit<React.HTMLAttributes<HTMLElement>, "title"> & {
    // The label chip on the top line, on the left; a block without one has no label on its line.
    title?: string;
    // A count pill after the label, on the left of the top line (#2629).
    count?: React.ReactNode;
    // Tabs in the bar of the top line, on the right (#2629). With no title, the block is named by the tab list.
    tabs?: SuiteTabs;
    // Actions in the bar of the top line, on the right, when the block has no tabs.
    actions?: React.ReactNode;
    icon?: SuiteIcon;
    description?: React.ReactNode;
    // Actions in the bar of the bottom line, on the right (#2629).
    footer?: React.ReactNode;
    // Lights the turning light around the block.
    glow?: boolean;
    tone?: "danger";
    // The chip upper-cases its label; "as-is" keeps a name whose case matters (a secret, a path).
    titleCase?: "upper" | "as-is";
    children?: React.ReactNode;
};

export function suiteTabId(panelId: string, value: string): string {
    return `${panelId}-tab-${value}`;
}

// The boxes of a line's items: a wrapper that is display: contents has no box of its own, so its children stand for it.
function lineBoxes(line: Element): HTMLElement[] {
    return Array.from(line.children).flatMap((el) =>
        getComputedStyle(el).display === "contents" ? lineBoxes(el) : [el as HTMLElement]
    );
}

// The gaps a line keeps round its items, as a CSS mask for the line's piece of the block's border (#2629). Each item cuts
// the border from its left edge to its right edge, plus its clearance on each side: --df-label-halo-width (4 px) for a
// label, a count, a bar or a button, --df-tile-halo-width (3 px) for the tile. The positions are layout offsets, which a
// transform or a scale does not change. A gap is only a hole in the border: no colour is painted in it.
function lineRuleMask(line: HTMLElement, withTile: boolean): string {
    const block = line.parentElement;
    if (block == null) {
        return "";
    }
    const style = getComputedStyle(line);
    const itemClear = Number.parseFloat(style.getPropertyValue("--df-label-halo-width")) || 4;
    const tileClear = Number.parseFloat(style.getPropertyValue("--df-tile-halo-width")) || 3;
    // The block's outer edge is one border (clientLeft) left of its padding edge, where the offsets are counted.
    const inset = block.clientLeft;
    const gaps: [number, number][] = [];
    const cut = (el: HTMLElement, left: number, clear: number) => {
        if (el.offsetWidth === 0 && el.offsetHeight === 0) {
            return;
        }
        gaps.push([left + inset - clear, left + inset + el.offsetWidth + clear]);
    };
    for (const el of lineBoxes(line)) {
        cut(el, line.offsetLeft + el.offsetLeft, itemClear);
    }
    if (withTile) {
        for (const el of Array.from(
            block.querySelectorAll<HTMLElement>(":scope > .df-icon-tile, :scope > .mt-cb-tile")
        )) {
            cut(el, el.offsetLeft, tileClear);
        }
    }
    const width = block.offsetWidth;
    gaps.sort((x, y) => x[0] - y[0]);
    const stops: string[] = [];
    let at = 0;
    for (const [a, b] of gaps) {
        const from = Math.max(at, a);
        if (b <= from) {
            continue;
        }
        stops.push(`#000 ${at}px ${from}px`, `transparent ${from}px ${b}px`);
        at = b;
    }
    stops.push(`#000 ${at}px ${width}px`);
    return `linear-gradient(to right, ${stops.join(", ")})`;
}

type ItemBox = { x: number; y: number; w: number; h: number; r: number; clear: number };

function num(style: CSSStyleDeclaration, name: string, fallback: number): number {
    return Number.parseFloat(style.getPropertyValue(name)) || fallback;
}

// The boxes of every item on the block's lines and of its tile, in the block's outer coordinates (layout offsets, which a
// transform does not change). Each box keeps its radius and the clearance the gutter round it keeps (#2629).
function itemBoxes(block: HTMLElement): ItemBox[] {
    const style = getComputedStyle(block);
    const itemClear = num(style, "--df-label-halo-width", 4);
    const tileClear = num(style, "--df-tile-halo-width", 3);
    const inset = block.clientLeft;
    const insetY = block.clientTop;
    const boxes: ItemBox[] = [];
    const add = (el: HTMLElement, x: number, y: number, clear: number) => {
        const w = el.offsetWidth;
        const h = el.offsetHeight;
        if (w === 0 && h === 0) {
            return;
        }
        const r = Math.min(Number.parseFloat(getComputedStyle(el).borderTopLeftRadius) || 0, w / 2, h / 2);
        boxes.push({ x, y, w, h, r, clear });
    };
    for (const line of Array.from(block.querySelectorAll<HTMLElement>(":scope > .df-pocket"))) {
        for (const el of lineBoxes(line)) {
            add(el, inset + line.offsetLeft + el.offsetLeft, insetY + line.offsetTop + el.offsetTop, itemClear);
        }
    }
    for (const el of Array.from(block.querySelectorAll<HTMLElement>(":scope > .df-icon-tile, :scope > .mt-cb-tile"))) {
        add(el, inset + el.offsetLeft, insetY + el.offsetTop, tileClear);
    }
    return boxes;
}

// The block's surface with a rounded hole round each of its items (the item's box plus its clearance, its radius plus the
// clearance), as an alpha mask: the surface and its border are cut there, and what is behind the block shows through
// the gutter. The content is not masked: the mask only goes on the surface's own pseudo-element (#2629).
function blockHoleMask(block: HTMLElement): string {
    const w = block.offsetWidth;
    const h = block.offsetHeight;
    if (w === 0 || h === 0) {
        return "";
    }
    const d: string[] = [`M0 0H${w}V${h}H0Z`];
    for (const b of itemBoxes(block)) {
        const x0 = b.x - b.clear;
        const y0 = b.y - b.clear;
        const x1 = b.x + b.w + b.clear;
        const y1 = b.y + b.h + b.clear;
        const r = Math.min(b.r + b.clear, (x1 - x0) / 2, (y1 - y0) / 2);
        d.push(
            `M${x0 + r} ${y0}H${x1 - r}A${r} ${r} 0 0 1 ${x1} ${y0 + r}V${y1 - r}A${r} ${r} 0 0 1 ${x1 - r} ${y1}` +
                `H${x0 + r}A${r} ${r} 0 0 1 ${x0} ${y1 - r}V${y0 + r}A${r} ${r} 0 0 1 ${x0 + r} ${y0}Z`
        );
    }
    const svg =
        `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}">` +
        `<path fill="#000" fill-rule="evenodd" d="${d.join("")}"/></svg>`;
    return `url("data:image/svg+xml,${encodeURIComponent(svg)}")`;
}

function applyBlockMask(block: HTMLElement | null) {
    if (block == null) {
        return;
    }
    block.style.setProperty("--df-block-mask", blockHoleMask(block));
}

// Measures the line's items and keeps the gaps in --df-rule-mask, again whenever the block or an item changes size.
function useLineRule(ref: React.RefObject<HTMLSpanElement>, withTile: boolean) {
    useLayoutEffect(() => {
        const line = ref.current;
        if (line == null) {
            return;
        }
        const apply = () => {
            line.style.setProperty("--df-rule-mask", lineRuleMask(line, withTile));
            applyBlockMask(line.parentElement);
        };
        apply();
        if (typeof ResizeObserver === "undefined") {
            return;
        }
        const observer = new ResizeObserver(apply);
        const block = line.parentElement;
        const watched: Element[] = [line, ...lineBoxes(line)];
        if (block != null) {
            observer.observe(block);
            if (withTile) {
                watched.push(...Array.from(block.querySelectorAll(":scope > .df-icon-tile, :scope > .mt-cb-tile")));
            }
        }
        for (const el of watched) {
            observer.observe(el);
        }
        return () => observer.disconnect();
    });
}

// The line of a block (#2629), the one component every block draws its top or bottom line with: start is what the block
// is (the label chip, a count), bar is what it does (a BlockBar of actions, or BlockTabs), on the right, out to the
// block's right border. bottom puts the line on the bottom border instead. The line draws its piece of the border itself,
// cut where its items sit.
export function BlockLine({
    start,
    bar,
    bottom,
    className,
}: {
    start?: React.ReactNode;
    bar?: React.ReactNode;
    bottom?: boolean;
    className?: string;
}) {
    const ref = useRef<HTMLSpanElement>(null);
    useLineRule(ref, !bottom);
    return (
        <span ref={ref} className={joinClasses("df-pocket", bottom && "df-pocket-bottom", className)}>
            {start}
            {bar}
        </span>
    );
}

// The bar of a line: the actions of a block, on the right of its line (#2629). Its buttons are BlockBarButton or carry
// the df-bar-btn class.
export function BlockBar({ children, className, ...rest }: React.HTMLAttributes<HTMLSpanElement>) {
    return (
        <span {...rest} className={joinClasses("df-bar", className)}>
            {children}
        </span>
    );
}

// A button of a block's bar: the ghost button of the line, with its fill on hover and while pressed.
export function BlockBarButton({
    className,
    ...rest
}: React.ButtonHTMLAttributes<HTMLButtonElement> & { children?: React.ReactNode }) {
    return <button type="button" {...rest} className={joinClasses("df-bar-btn", className)} />;
}

// The tabs of a block's bar: one tab stop on the selected tab, the arrows and Home / End move and choose (WAI-ARIA
// tabs with automatic activation, the way ToggleGroup moves).
export function BlockTabs({ tabs }: { tabs: SuiteTabs }) {
    const listRef = useRef<HTMLSpanElement>(null);
    const selectedIndex = tabs.tabs.findIndex((t) => t.value === tabs.selected);
    const tabStop = selectedIndex < 0 ? 0 : selectedIndex;
    const onKeyDown = (e: React.KeyboardEvent<HTMLSpanElement>) => {
        const nodes = Array.from(listRef.current?.querySelectorAll<HTMLElement>('[role="tab"]') ?? []);
        const next = nextToggleIndex(e.key, nodes.indexOf(document.activeElement as HTMLElement), tabs.tabs.length);
        if (next < 0) {
            return;
        }
        e.preventDefault();
        nodes[next]?.focus();
        tabs.onSelect(tabs.tabs[next].value);
    };
    return (
        <span ref={listRef} role="tablist" aria-label={tabs.label} className="df-bar df-bar-tabs" onKeyDown={onKeyDown}>
            {tabs.tabs.map((tab, i) => (
                <button
                    key={tab.value}
                    type="button"
                    role="tab"
                    id={tabs.panelId ? suiteTabId(tabs.panelId, tab.value) : undefined}
                    aria-selected={tab.value === tabs.selected}
                    aria-controls={tabs.panelId}
                    tabIndex={i === tabStop ? 0 : -1}
                    data-tip={tab.title}
                    className="df-bar-btn df-bar-tab"
                    onClick={(e) => {
                        e.stopPropagation();
                        tabs.onSelect(tab.value);
                    }}
                >
                    {tab.mark}
                    <span>{tab.label}</span>
                </button>
            ))}
            {tabs.more ? (
                <button
                    type="button"
                    aria-haspopup="menu"
                    data-tip={tabs.more.title}
                    className="df-bar-btn df-bar-tab"
                    onClick={tabs.more.onOpen}
                >
                    {tabs.more.label}
                </button>
            ) : null}
        </span>
    );
}

export function SectionBlock({
    title,
    count,
    tabs,
    actions,
    icon: Icon,
    description,
    footer,
    glow,
    tone,
    titleCase,
    children,
    className,
    ...rest
}: SectionBlockProps) {
    const headingId = useId();
    const named = !!title || tabs != null;
    const topBar = tabs != null ? <BlockTabs tabs={tabs} /> : actions != null ? <BlockBar>{actions}</BlockBar> : null;
    return (
        <section
            aria-labelledby={title && tabs == null ? headingId : undefined}
            {...rest}
            className={joinClasses("df-block", className)}
            data-untitled={named ? undefined : ""}
            data-line={title || topBar ? "" : undefined}
            data-footer={footer ? "" : undefined}
            data-tone={tone}
            data-chip-case={titleCase === "as-is" ? "as-is" : undefined}
        >
            <GlowRing on={glow} />
            {Icon ? (
                <span className="df-icon-tile" aria-hidden>
                    <Icon strokeWidth={2} aria-hidden />
                </span>
            ) : null}
            {title || topBar ? (
                <BlockLine
                    start={
                        title ? (
                            <>
                                <span className="df-chip">
                                    <h3 id={headingId} className="df-chip-text">
                                        {title}
                                    </h3>
                                </span>
                                {count}
                            </>
                        ) : null
                    }
                    bar={topBar}
                />
            ) : null}
            <div className="df-block-body">
                {description ? <p className="df-block-desc">{description}</p> : null}
                {children}
            </div>
            {footer ? <BlockLine bottom bar={<BlockBar>{footer}</BlockBar>} /> : null}
        </section>
    );
}

const DominoCount = 8;
type CycleAnimation = Pick<Animation, "startTime" | "effect">;

// Every domino chain falls on one clock (#1399): its start goes back onto the last whole cycle counted from the
// document timeline's origin. Chains started apart would otherwise change on different frames (N chains, N times the
// frames), and Chromium runs a main-thread frame at each lap of each phase. Back, never forward: a start in the
// future would leave the bars lying flat until it comes.
export function snapToCycle(anim: CycleAnimation) {
    if (anim.startTime == null) {
        return;
    }
    const duration = anim.effect?.getComputedTiming().duration;
    if (typeof duration !== "number" || !Number.isFinite(duration) || !(duration > 0)) {
        return;
    }
    const start = Number(anim.startTime);
    const snapped = Math.floor(start / duration) * duration;
    if (Math.abs(snapped - start) < 0.01) {
        return;
    }
    anim.startTime = snapped;
}

// Run when a bar's animation starts: on mount, and when the dominoes move again after standing still.
function snapDomino(bar: Element) {
    for (const anim of bar.getAnimations?.() ?? []) {
        anim.ready.then(() => snapToCycle(anim)).catch(() => {});
    }
}

// Waiting = domino (DS-UI-WAIT, #1714): every place the user waits for an action or an agent works shows this loader,
// sized for its place. "inline" sits in a button, a line of text or a panel header, in the text colour; "card" is the
// accent chain at half size, for a card, a row or a section that waits; "large" is the accent chain of a panel's first
// draw (LoadingState). A determinate progress bar is the only other waiting sign, for work that knows its share done.
export type DominoSize = "inline" | "card" | "large";

const DominoSizeClass: Record<DominoSize, string> = {
    inline: "df-domino-loader",
    card: "df-dominos df-dominos-card",
    large: "df-dominos",
};

export type DominoLoaderProps = {
    size?: DominoSize;
    // Names what works when the loader stands alone (a status); without it the loader is hidden from assistive tech,
    // because a text next to it already says it.
    label?: string;
    className?: string;
};

// The suite's working indicator, the falling dominoes (#739). Shared source: Notulia's
// src/components/ui/domino-loader.tsx and the .dominos / .domino-loader rules of its src/index.css, themselves a port
// of LoaderPiece.vue from the DiamondForge design system. Keep the geometry and timing in step between the apps.
// The card and large sizes stand where content is to come (a first draw): they say so with data-df-waiting, which the
// app reads to keep a panel's frame until its content is there (MoltenTerm's panel-ready.ts). The inline size is a busy
// mark next to content already drawn.
export function DominoLoader({ size = "inline", label, className }: DominoLoaderProps) {
    return (
        <span
            className={joinClasses(DominoSizeClass[size] ?? DominoSizeClass.inline, className)}
            data-df-waiting={size === "card" || size === "large" ? "" : undefined}
            role={label ? "status" : undefined}
            aria-label={label || undefined}
            aria-hidden={label ? undefined : true}
            onAnimationStart={(e) => snapDomino(e.target as Element)}
        >
            {Array.from({ length: DominoCount }, (_, i) => (
                <span key={i} />
            ))}
        </span>
    );
}

// The suite's loading state (#1070): the large dominoes over what loads, filling the room the content will take, so
// nothing moves when it arrives. Only for a first draw: a refresh keeps the content and shows the inline dominoes.
export function LoadingState({ caption, className, testId }: { caption: string; className?: string; testId?: string }) {
    return (
        <div
            className={joinClasses("df-loading-state", className)}
            role="status"
            aria-live="polite"
            aria-busy="true"
            data-testid={testId}
        >
            <DominoLoader size="large" />
            <p className="df-loading-caption">{caption}</p>
        </div>
    );
}

// Rows flush with the block's edges, divided by hairlines; they close the block.
export function BlockRows({ children, className, ...rest }: React.HTMLAttributes<HTMLDivElement>) {
    return (
        <div {...rest} className={joinClasses("df-block-rows", className)}>
            {children}
        </div>
    );
}

// Option rows stacked under a row or inside a block, divided by hairlines: one radio group.
export function OptionList({ children, className, ...rest }: React.HTMLAttributes<HTMLDivElement>) {
    return (
        <div role="radiogroup" {...rest} className={joinClasses("df-option-list", className)}>
            {children}
        </div>
    );
}

export function RadioDot() {
    return <span className="df-radio" aria-hidden />;
}

export type OptionRowProps = {
    name: string;
    selected: boolean;
    onSelect: () => void;
    label: string;
    icon?: SuiteIcon;
    // Muted text after the label.
    meta?: string;
    disabled?: boolean;
    // The "Selected" mark, in the app's language.
    selectedLabel: string;
    className?: string;
    value?: string;
};

export function OptionRow({
    name,
    selected,
    onSelect,
    label,
    icon: Icon,
    meta,
    disabled,
    selectedLabel,
    className,
    value,
}: OptionRowProps) {
    return (
        <label
            className={joinClasses("df-option-row", className)}
            data-selected={selected ? "" : undefined}
            data-disabled={disabled ? "" : undefined}
            data-option={value}
        >
            <input
                type="radio"
                className="df-sr-only"
                name={name}
                value={value}
                checked={selected}
                disabled={disabled}
                onChange={onSelect}
            />
            <RadioDot />
            {Icon ? <Icon className="df-option-icon" aria-hidden /> : null}
            <span className="df-option-label">
                {label}
                {meta ? <span className="df-option-meta">{meta}</span> : null}
            </span>
            {selected ? <span className="df-option-selected">{selectedLabel}</span> : null}
        </label>
    );
}

export type CheckRowProps = {
    checked: boolean;
    onChange: (checked: boolean) => void;
    label: React.ReactNode;
    // A line under the label.
    description?: React.ReactNode;
    // What stands before the label: a marker, an icon.
    lead?: React.ReactNode;
    // What belongs to the row at its end, outside the label so that using it never toggles the row.
    trailing?: React.ReactNode;
    disabled?: boolean;
    className?: string;
    value?: string;
};

// One place among several that can all be on: a real checkbox inside a label, over the same faint accent wash as an
// option row's choice (#2531).
export function CheckRow({
    checked,
    onChange,
    label,
    description,
    lead,
    trailing,
    disabled,
    className,
    value,
}: CheckRowProps) {
    return (
        <div
            className={joinClasses("df-check-row", className)}
            data-checked={checked ? "" : undefined}
            data-disabled={disabled ? "" : undefined}
            data-option={value}
        >
            <label className="df-check-main">
                <input
                    type="checkbox"
                    className="df-sr-only"
                    value={value}
                    checked={checked}
                    disabled={disabled}
                    onChange={(e) => onChange(e.target.checked)}
                />
                <span className="df-check" aria-hidden>
                    <Check strokeWidth={3} aria-hidden />
                </span>
                {lead ? <span className="df-check-lead">{lead}</span> : null}
                <span className="df-check-text">
                    <span className="df-check-label">{label}</span>
                    {description ? <span className="df-check-desc">{description}</span> : null}
                </span>
            </label>
            {trailing}
        </div>
    );
}

export type ToggleOption<T extends string> = { value: T; label: string; icon?: SuiteIcon; title?: string };

// Arrow keys move and choose, Home and End jump (WAI-ARIA radio group); -1 when the key is not one of them.
export function nextToggleIndex(key: string, from: number, count: number): number {
    if (count === 0) {
        return -1;
    }
    switch (key) {
        case "ArrowRight":
        case "ArrowDown":
            return from < 0 ? 0 : (from + 1) % count;
        case "ArrowLeft":
        case "ArrowUp":
            return from < 0 ? count - 1 : (from - 1 + count) % count;
        case "Home":
            return 0;
        case "End":
            return count - 1;
        default:
            return -1;
    }
}

// The suite's signature (#740): "MoltenTerm 1.0.0 · A DiamondForge product", muted and small, in the app's quiet
// places (the end of Settings' sidebar, under the version in the version history), never on a work surface. Each app
// passes its name, its version and its translation of the label.
export function SuiteSignature({
    product,
    version,
    label,
    className,
}: {
    product?: string;
    version?: string;
    label: string;
    className?: string;
}) {
    const name = [product, version].filter(Boolean).join(" ");
    return (
        <p className={joinClasses("df-signature", className)} data-suite-signature="">
            {name ? (
                <>
                    <span className="df-signature-product">{name} ·</span>{" "}
                </>
            ) : null}
            <span className="df-signature-label">{label}</span>
        </p>
    );
}

// Exclusive choices as separate bordered rectangles, the chosen one outlined in the accent; one tab stop.
export function ToggleGroup<T extends string>({
    label,
    options,
    selected,
    onSelect,
    className,
}: {
    label: string;
    options: ToggleOption<T>[];
    selected: T;
    onSelect: (value: T) => void;
    className?: string;
}) {
    const groupRef = useRef<HTMLDivElement>(null);
    const selectedIndex = options.findIndex((o) => o.value === selected);
    const tabStop = selectedIndex < 0 ? 0 : selectedIndex;
    const onKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
        const radios = Array.from(groupRef.current?.querySelectorAll<HTMLElement>('[role="radio"]') ?? []);
        const next = nextToggleIndex(e.key, radios.indexOf(document.activeElement as HTMLElement), options.length);
        if (next < 0) {
            return;
        }
        e.preventDefault();
        radios[next]?.focus();
        onSelect(options[next].value);
    };
    return (
        <div
            ref={groupRef}
            role="radiogroup"
            aria-label={label}
            className={joinClasses("df-toggle-group", className)}
            onKeyDown={onKeyDown}
        >
            {options.map((o, i) => {
                const Icon = o.icon;
                return (
                    <button
                        key={o.value}
                        type="button"
                        role="radio"
                        aria-checked={o.value === selected}
                        title={o.title}
                        tabIndex={i === tabStop ? 0 : -1}
                        className="df-toggle"
                        onClick={() => onSelect(o.value)}
                    >
                        {Icon ? <Icon aria-hidden /> : null}
                        {o.label}
                    </button>
                );
            })}
        </div>
    );
}
