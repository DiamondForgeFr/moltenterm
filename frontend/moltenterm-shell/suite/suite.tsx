// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// DiamondForge suite kit (#658): plain React over suite.css, with no app import and no Tailwind class, so the folder
// moves as is into the shared UI kit. Text comes from the caller (each app owns its translations); icons are
// components, the suite's Lucide set (suite-icons.ts).

import { Check, ChevronRight } from "lucide-react";
import { useId, useLayoutEffect, useRef } from "react";
import { type FitBarController, FitSelector, startFitBar } from "./fit-bar";
import { type Box, type Frame, holeOf, ruleClip, surfaceClip } from "./line-geometry";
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

export type SectionBlockProps = Omit<React.HTMLAttributes<HTMLElement>, "title" | "onToggle"> & {
    ref?: React.Ref<HTMLElement>;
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
    // A folding block (#2641): the label chip is the toggle, with a chevron before the name, and a folded block keeps only
    // its line (tile, chip, count, bar). The caller owns the state: `open` (true unless told otherwise) and `onToggle`.
    collapsible?: boolean;
    open?: boolean;
    onToggle?: (open: boolean) => void;
    // Attributes of the fold button (a test id, an event handler of the caller's), for a block that is collapsible.
    foldProps?: Omit<
        React.ButtonHTMLAttributes<HTMLButtonElement>,
        "type" | "className" | "aria-expanded" | "aria-controls"
    > & { "data-testid"?: string };
    // One compact line of muted text under the label (#2641): what the block holds in a few words, for a block whose
    // content opens on rows or a group band, so that none of them touches the line. It goes with the body when folded,
    // and a line cut short shows its whole text through the tip.
    summary?: string;
    // What the tip says when it says more than the line (the whole sentence a part of the summary is cut from).
    summaryTip?: string;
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

const px = (v: string) => Number.parseFloat(v) || 0;

// The block's border box in layout pixels, from its computed style (fractional, unlike offsetWidth), and where it sits on
// the screen: a transform scale is divided out of the screen measures, so every item and the block share one unit.
function measureFrame(block: HTMLElement): Frame {
    const bb = block.getBoundingClientRect();
    const cs = getComputedStyle(block);
    const sides = (...names: string[]) => names.reduce((sum, name) => sum + px(cs.getPropertyValue(name)), 0);
    const boxed = cs.boxSizing === "border-box";
    const w = boxed
        ? px(cs.width)
        : px(cs.width) + sides("padding-left", "padding-right", "border-left-width", "border-right-width");
    const h = boxed
        ? px(cs.height)
        : px(cs.height) + sides("padding-top", "padding-bottom", "border-top-width", "border-bottom-width");
    return { left: bb.left, top: bb.top, sx: w > 0 ? bb.width / w : 1, sy: h > 0 ? bb.height / h : 1, w, h };
}

// One item's box in the frame's coordinates, with the clearance the gutter keeps round it; none for an item with no box.
function boxOf(el: HTMLElement, frame: Frame, clear: number): Box | null {
    const r = el.getBoundingClientRect();
    if (r.width === 0 && r.height === 0) {
        return null;
    }
    const w = r.width / frame.sx;
    const h = r.height / frame.sy;
    return {
        x: (r.left - frame.left) / frame.sx,
        y: (r.top - frame.top) / frame.sy,
        w,
        h,
        r: Math.min(px(getComputedStyle(el).borderTopLeftRadius), w / 2, h / 2),
        clear,
    };
}

const TileSelector = ":scope > .df-icon-tile";

function tileBoxes(block: HTMLElement, frame: Frame): Box[] {
    const clear = px(getComputedStyle(block).getPropertyValue("--df-tile-halo-width")) || 3;
    return Array.from(block.querySelectorAll<HTMLElement>(TileSelector))
        .map((el) => boxOf(el, frame, clear))
        .filter((b) => b != null);
}

// The boxes of the items on one line, in the frame's coordinates, with the clearance the line gives them.
function lineItemBoxes(line: HTMLElement, frame: Frame, withTile: boolean, block: HTMLElement): Box[] {
    const clear = px(getComputedStyle(line).getPropertyValue("--df-label-halo-width")) || 4;
    const items = lineBoxes(line)
        .map((el) => boxOf(el, frame, clear))
        .filter((b) => b != null);
    return withTile ? [...items, ...tileBoxes(block, frame)] : items;
}

// The gaps a line keeps round its items, as a clip path for the line's piece of the block's border (#2629): each item cuts
// the border from its left edge to its right edge, plus its clearance. A gap is a hole in the border only, no colour.
function lineRuleClip(line: HTMLElement, withTile: boolean): string {
    const block = line.parentElement;
    if (block == null) {
        return "";
    }
    const frame = measureFrame(block);
    return ruleClip(frame, lineItemBoxes(line, frame, withTile, block), devicePixelRatio);
}

// The block's surface with a rounded hole round each item on its lines and round its tile (#2629): the surface and its
// border are cut there, and what is behind the block shows through the gutter. The content is not clipped.
function applyBlockClip(block: HTMLElement | null) {
    if (block == null) {
        return;
    }
    const frame = measureFrame(block);
    const lines = Array.from(block.querySelectorAll<HTMLElement>(":scope > .df-pocket"));
    const boxes = [...lines.flatMap((line) => lineItemBoxes(line, frame, false, block)), ...tileBoxes(block, frame)];
    block.style.setProperty(
        "--df-block-clip",
        surfaceClip(
            frame,
            boxes.map((b) => holeOf(b, frame, devicePixelRatio))
        )
    );
    // The turning light runs inside the border, on the padding box: the same gutter is cut out of it, so it stops short
    // of an item as the line does, and the items (above it) hide it where they sit.
    const cs = getComputedStyle(block);
    const dx = px(cs.borderLeftWidth);
    const dy = px(cs.borderTopWidth);
    const inner: Frame = {
        ...frame,
        left: frame.left + dx * frame.sx,
        top: frame.top + dy * frame.sy,
        w: frame.w - dx - px(cs.borderRightWidth),
        h: frame.h - dy - px(cs.borderBottomWidth),
    };
    block.style.setProperty(
        "--df-glow-clip",
        surfaceClip(
            inner,
            boxes.map((b) => holeOf({ ...b, x: b.x - dx, y: b.y - dy }, inner, devicePixelRatio))
        )
    );
}

// Calls back when the window's device scale changes (the window moves to another screen): the gutter's edges sit on the
// device-pixel grid, and a size observer does not see a scale change. Returns what stops it.
function watchScale(onChange: () => void): () => void {
    if (typeof matchMedia !== "function") {
        return () => {};
    }
    let media: MediaQueryList;
    const changed = () => {
        onChange();
        listen();
    };
    const listen = () => {
        media?.removeEventListener("change", changed);
        media = matchMedia(`(resolution: ${devicePixelRatio}dppx)`);
        media.addEventListener("change", changed);
    };
    listen();
    return () => media.removeEventListener("change", changed);
}

// Measures the line's items and keeps the gaps in --df-rule-clip, again whenever the block or an item changes size.
function useLineRule(ref: React.RefObject<HTMLSpanElement>, withTile: boolean) {
    useLayoutEffect(() => {
        const line = ref.current;
        if (line == null) {
            return;
        }
        const apply = () => {
            line.style.setProperty("--df-rule-clip", lineRuleClip(line, withTile));
            applyBlockClip(line.parentElement);
        };
        apply();
        const stopScale = watchScale(apply);
        if (typeof ResizeObserver === "undefined") {
            return stopScale;
        }
        const observer = new ResizeObserver(apply);
        const block = line.parentElement;
        const watched: Element[] = [line, ...lineBoxes(line)];
        if (block != null) {
            observer.observe(block);
            if (withTile) {
                watched.push(...Array.from(block.querySelectorAll(TileSelector)));
            }
        }
        for (const el of watched) {
            observer.observe(el);
        }
        let live = true;
        void document.fonts?.ready.then(() => {
            if (live) {
                apply();
            }
        });
        return () => {
            live = false;
            observer.disconnect();
            stopScale();
        };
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
// the df-bar-btn class. A bar of BarTools fits the room its line has (#2694, fit-bar.ts): it gives up its place icons,
// then its labels from right to left, then is icons only. A bar with nothing to give up is not measured.
export function BlockBar({ children, className, ...rest }: React.HTMLAttributes<HTMLSpanElement>) {
    const ref = useRef<HTMLSpanElement>(null);
    useFittedBar(ref);
    return (
        <span {...rest} ref={ref} className={joinClasses("df-bar", className)}>
            {children}
        </span>
    );
}

// One observer for the bar's whole life, not one per render. The first effect runs after every render, since a tool
// arriving or a label changing is a render of the bar's owner: it starts the fit when the bar has something to give up,
// stops it when it no longer has, and otherwise asks the running fit to look at the bar's items and their words (it fits
// again only when those changed). The second ends it with the bar.
function useFittedBar(ref: React.RefObject<HTMLSpanElement>) {
    const fit = useRef<FitBarController | null>(null);
    useLayoutEffect(() => {
        const bar = ref.current;
        if (bar == null) {
            return;
        }
        if (bar.querySelector(FitSelector) == null) {
            fit.current?.stop();
            fit.current = null;
        } else if (fit.current == null) {
            fit.current = startFitBar(bar);
        } else {
            fit.current.update();
        }
    });
    useLayoutEffect(
        () => () => {
            fit.current?.stop();
            fit.current = null;
        },
        []
    );
}

// A button of a block's bar: the ghost button of the line, with its fill on hover and while pressed. It takes a ref, as
// any button does (React 19: a ref is a prop).
export function BlockBarButton({
    className,
    ...rest
}: React.ComponentPropsWithRef<"button"> & { children?: React.ReactNode }) {
    return <button type="button" {...rest} className={joinClasses("df-bar-btn", className)} />;
}

// The block's identity icon on its top-left corner (#2611): the one icon tile, brass in MoltenTerm. It is the block's own
// child, which BlockLine measures to cut the gutter round it. Display only.
export function BlockTile({ children, className, ...rest }: React.HTMLAttributes<HTMLSpanElement>) {
    return (
        <span {...rest} className={joinClasses("df-icon-tile", className)} aria-hidden>
            {children}
        </span>
    );
}

export type BlockFold = {
    open: boolean;
    onToggle: () => void;
    // The id of the body the chip folds.
    controls?: string;
    props?: SectionBlockProps["foldProps"];
};

// The label chip of a block's line: the block's name, in capitals. heading is the level of the name, one per section.
// fold (#2641) makes the chip the block's fold toggle: the name is a button inside the heading, with a chevron before it
// that turns down while the block is open. The button's name is the title, so the kit holds no text of its own.
export function BlockChip({
    id,
    heading: Heading = "h3",
    fold,
    children,
}: {
    id?: string;
    heading?: "h2" | "h3";
    fold?: BlockFold;
    children: React.ReactNode;
}) {
    if (fold == null) {
        return (
            <span className="df-chip">
                <Heading id={id} className="df-chip-text">
                    {children}
                </Heading>
            </span>
        );
    }
    return (
        <span className="df-chip" data-fold="">
            <Heading id={id} className="df-chip-text">
                <button
                    {...fold.props}
                    type="button"
                    className="df-chip-fold"
                    aria-expanded={fold.open}
                    aria-controls={fold.controls}
                    onClick={(e) => {
                        fold.props?.onClick?.(e);
                        fold.onToggle();
                    }}
                >
                    <ChevronRight className="df-fold-mark" strokeWidth={2.5} aria-hidden />
                    <span className="df-chip-fold-text">{children}</span>
                </button>
            </Heading>
        </span>
    );
}

// The count pill on the label's side of a block's line, after the label chip (#2640): a number, a place count, a scope,
// what the block stands for. The one pill of the kind, 24 px (#2645): a tag on a line is this pill with its own content.
export function BlockCount({ className, children, ...rest }: React.HTMLAttributes<HTMLSpanElement>) {
    return (
        <span {...rest} className={joinClasses("df-count", className)}>
            {children}
        </span>
    );
}

// The tabs of a block's bar: one tab stop on the selected tab, the arrows and Home / End move and choose (WAI-ARIA
// tabs with automatic activation, the way ToggleGroup moves).
export function BlockTabs({ tabs }: { tabs: SuiteTabs }) {
    const listRef = useRef<HTMLSpanElement>(null);
    const tabStop = toggleTabStop(tabs.tabs.findIndex((t) => t.value === tabs.selected));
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
                    <span>{tab.label}</span>
                    {tab.mark}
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
    collapsible,
    open = true,
    onToggle,
    foldProps,
    summary,
    summaryTip,
    children,
    className,
    ...rest
}: SectionBlockProps) {
    const headingId = useId();
    const bodyId = useId();
    const named = !!title || tabs != null;
    const folds = !!collapsible && !!title;
    const folded = folds && !open;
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
            data-summary={summary && !folded ? "" : undefined}
            data-folded={folded ? "" : undefined}
        >
            <GlowRing on={glow} />
            {Icon ? (
                <BlockTile>
                    <Icon strokeWidth={2} aria-hidden />
                </BlockTile>
            ) : null}
            {title || topBar ? (
                <BlockLine
                    start={
                        title ? (
                            <>
                                <BlockChip
                                    id={headingId}
                                    fold={
                                        folds
                                            ? {
                                                  open,
                                                  onToggle: () => onToggle?.(!open),
                                                  controls: bodyId,
                                                  props: foldProps,
                                              }
                                            : undefined
                                    }
                                >
                                    {title}
                                </BlockChip>
                                {count}
                            </>
                        ) : null
                    }
                    bar={topBar}
                />
            ) : null}
            <div id={folds ? bodyId : undefined} className="df-block-body" hidden={folded || undefined}>
                {summary ? (
                    <p className="df-block-summary" data-tip={summaryTip ?? summary}>
                        {summary}
                    </p>
                ) : null}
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

export type LoadingStateProps = {
    // What loads: the panel's first draw, the large dominoes over this caption. Without one, the state is the room of
    // rows to come: the card-size dominoes, as tall as `height`, or as `rows` rows of `rowHeight` px.
    caption?: string;
    rows?: number;
    rowHeight?: number;
    height?: number;
    // The rows have a margin of their own.
    inset?: boolean;
    // The room is a well of its own.
    tinted?: boolean;
    className?: string;
    testId?: string;
};

// The suite's loading state (#1070): the large dominoes over what loads, filling the room the content will take, so
// nothing moves when it arrives. Only for a first draw: a refresh keeps the content and shows the inline dominoes.
// Its rows form (#2646) stands where rows are to come inside a block or a list, with the card-size chain.
export function LoadingState({
    caption,
    rows,
    rowHeight,
    height,
    inset,
    tinted,
    className,
    testId,
}: LoadingStateProps) {
    if (caption == null) {
        const room = height ?? (rows ?? 0) * (rowHeight ?? 0);
        return (
            <div
                className={joinClasses("df-loading-rows", className)}
                style={room > 0 ? { minHeight: room } : undefined}
                data-inset={inset ? "" : undefined}
                data-tinted={tinted ? "" : undefined}
                aria-busy="true"
                data-testid={testId}
            >
                <DominoLoader size="card" />
            </div>
        );
    }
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
export function BlockRows({ children, className, ...rest }: React.ComponentPropsWithRef<"div">) {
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
    // The description is a sentence that says what the row does (what an option erases): it wraps instead of being cut.
    descriptionWraps?: boolean;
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
    descriptionWraps,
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
            data-wraps={descriptionWraps ? "" : undefined}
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

// The one tab stop of a roving group: the chosen one, else the first (the chosen index is -1 when nothing matches).
export function toggleTabStop(selectedIndex: number): number {
    return selectedIndex < 0 ? 0 : selectedIndex;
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
    const tabStop = toggleTabStop(options.findIndex((o) => o.value === selected));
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
                        data-tip={o.title}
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
