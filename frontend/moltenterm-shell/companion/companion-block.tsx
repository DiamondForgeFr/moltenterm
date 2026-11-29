// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The one block every section of the companion is drawn in (FR-SHELL-018, #2441, companion-dashboard.css): the suite's
// block (suite/suite.tsx, #2640), a brass icon tile on its top-left corner, then on its top line (#2625) the label chip
// or tabs and count pills, its tools on their own bar on the right, its content, and its one link as its last row. The
// block, its tile, its chip, its count and its line are the suite's components and CSS; what is the companion's own is
// laid on top of them: the flow's place, the cap and the arranging controls. Display only. While the dashboard is arranged
// (#2467) a block of the flow wears the arranging controls in place of its tools (and of its tabs), in its bar, its tile
// is its handle (#2666), and its content is held still under them (companion-arrange-context.ts). A block of the flow
// stops at 500 px (#2477): past it its body is clipped and faded, and a bar at its foot unfolds it
// (companion-block-cap.ts).

import { cn, makeIconClass } from "@/util/util";
import {
    createContext,
    forwardRef,
    useCallback,
    useContext,
    useEffect,
    useId,
    useLayoutEffect,
    useRef,
    useState,
} from "react";
import { useT } from "../i18n/i18n";
import { BlockBar, BlockBarButton, BlockChip, BlockLine, BlockTile } from "../suite/suite";
import { ArrangeContext } from "./companion-arrange-context";
import {
    BlockCapContext,
    BlockFollow,
    BlockMeasure,
    capFoot,
    capState,
    followBlockCap,
    NoCap,
} from "./companion-block-cap";

export type CompanionBlockProps = {
    // The block's place in the flow (data-flow-id), which the flow measures and positions.
    flowId?: string;
    icon?: React.ReactNode;
    // The label chip's text; tabs replace it (the block is then named by its aria-label).
    label?: React.ReactNode;
    tabs?: React.ReactNode;
    // Off chips after the label: a count, "Hidden".
    chips?: React.ReactNode;
    tools?: React.ReactNode;
    foot?: React.ReactNode;
    tone?: "waiting";
    // The chip's heading level: the hero names the companion (h2), every other block a section (h3).
    heading?: "h2" | "h3";
    // The selector of the rows the block lists, which the cap counts to say how many it hides ("Show all · 18 more"); a
    // block without rows says "Show all" alone (#2477).
    rows?: string;
    className?: string;
    style?: React.CSSProperties;
    children?: React.ReactNode;
} & Omit<React.HTMLAttributes<HTMLElement>, "children">;

// The block's cap (#2477): measured in the page while the dashboard gives the block a say in it (a block of the flow),
// nothing otherwise.
function useBlockCap(
    id: string,
    rows: string,
    section: React.RefObject<HTMLElement>,
    body: React.RefObject<HTMLElement>
) {
    const cap = useContext(BlockCapContext);
    const enabled = cap != null && id != null;
    const unfolded = enabled && cap.unfolded(id);
    const [measure, setMeasure] = useState<BlockMeasure>(NoCap);
    const drawn = useRef(measure);
    drawn.current = measure;
    const follow = useRef<BlockFollow>(null);
    useLayoutEffect(() => {
        if (!enabled || section.current == null || body.current == null) {
            return;
        }
        follow.current = followBlockCap(section.current, body.current, rows, setMeasure, undefined, drawn.current);
        return () => {
            follow.current?.stop();
            follow.current = null;
        };
    }, [enabled, rows]);
    // The block is measured again once it is folded or unfolded, and once it turned tall: the rows the cap hides are
    // counted in the folded layout, which the attributes only give after a render.
    const state = capState(measure, unfolded);
    useLayoutEffect(() => {
        follow.current?.measure();
    }, [enabled, rows, unfolded, measure.tall]);
    const toggle = useCallback(() => cap?.toggle(id), [cap, id]);
    return {
        unfolded,
        measure: enabled ? measure : NoCap,
        state: enabled ? state : capState(NoCap, false),
        toggle,
    };
}

// A list of the block that holds some rows back ("Show all · N more", "Show less" once open) is one bottom line of the
// block (#2629): the list registers its hidden rows and its fold here, and the block draws the line on its bottom
// border, on the right, as it draws its cap. The list keeps its own fold; the block only shows it.
export type BlockMore = { hidden: number; open: boolean; onToggle: () => void; testId?: string };

const BlockMoreContext = createContext<((more: BlockMore | null) => void) | null>(null);

export function useBlockMore(hidden: number, open: boolean, onToggle: () => void, testId?: string) {
    const register = useContext(BlockMoreContext);
    const toggle = useRef(onToggle);
    toggle.current = onToggle;
    useLayoutEffect(() => {
        register?.({ hidden, open, onToggle: () => toggle.current(), testId });
    }, [register, hidden, open, testId]);
    useLayoutEffect(() => () => register?.(null), [register]);
}

export const CompanionBlock = forwardRef<HTMLElement, CompanionBlockProps>(function CompanionBlock(
    { flowId, icon, label, tabs, chips, tools, foot, tone, heading = "h3", rows, className, children, ...rest },
    ref
) {
    const headingId = useId();
    const arrange = useContext(ArrangeContext);
    const chrome = flowId != null ? arrange?.chromeOf(flowId) : null;
    const toolsShown = chrome != null ? chrome.tools : tools;
    const tabsShown = chrome != null ? null : tabs;
    const sectionRef = useRef<HTMLElement>(null);
    const bodyRef = useRef<HTMLDivElement>(null);
    const cap = useBlockCap(flowId, rows, sectionRef, bodyRef);
    const [listMore, setListMore] = useState<BlockMore>(null);
    const listShown = listMore != null && (listMore.hidden > 0 || listMore.open);
    const bottomLine = cap.measure.tall || listShown;
    const named = label != null && rest["aria-label"] == null;
    const setSection = useCallback(
        (el: HTMLElement) => {
            sectionRef.current = el;
            if (typeof ref === "function") {
                ref(el);
            } else if (ref != null) {
                ref.current = el;
            }
        },
        [ref]
    );
    return (
        <BlockMoreContext.Provider value={setListMore}>
            <section
                ref={setSection}
                aria-labelledby={named ? headingId : undefined}
                {...rest}
                {...chrome?.attrs}
                className={cn("df-block mt-cb", className)}
                data-flow-id={flowId}
                data-tone={tone}
                data-foot={foot ? "" : undefined}
                data-capped={cap.state.capped ? "" : undefined}
                data-open={cap.state.open ? "" : undefined}
                data-line={label != null || tabs != null || chips != null || toolsShown != null ? "" : undefined}
                data-footer={bottomLine ? "" : undefined}
            >
                {icon != null ? (
                    <BlockTile data-handle={chrome?.handle != null ? "" : undefined}>
                        {icon}
                        {chrome?.handle != null ? (
                            <i className="fa fa-solid fa-grip-vertical mt-cb-handle-grip" aria-hidden="true" />
                        ) : null}
                    </BlockTile>
                ) : null}
                {icon != null ? (chrome?.handle ?? null) : null}
                {label != null || tabs != null || chips != null || toolsShown != null ? (
                    <BlockLine
                        start={
                            <>
                                {label != null ? (
                                    <BlockChip id={headingId} heading={heading}>
                                        {label}
                                    </BlockChip>
                                ) : null}
                                {chips}
                            </>
                        }
                        bar={
                            tabsShown != null ? (
                                <span className="df-pocket-group">{tabsShown}</span>
                            ) : toolsShown != null ? (
                                <BlockBar>{toolsShown}</BlockBar>
                            ) : null
                        }
                    />
                ) : null}
                <div ref={bodyRef} className="mt-cb-body" inert={chrome != null}>
                    {children}
                </div>
                {foot ? (
                    <div className="mt-cb-foot" inert={chrome != null}>
                        {foot}
                    </div>
                ) : null}
                {cap.measure.tall ? (
                    <BlockCapBar
                        open={cap.unfolded}
                        hidden={cap.measure.hidden}
                        describedBy={named ? headingId : undefined}
                        inert={chrome != null}
                        onToggle={cap.toggle}
                    />
                ) : listShown ? (
                    <BlockCapBar
                        open={listMore.open}
                        hidden={listMore.hidden}
                        describedBy={named ? headingId : undefined}
                        inert={chrome != null}
                        onToggle={listMore.onToggle}
                        testId={listMore.testId}
                    />
                ) : null}
            </section>
        </BlockMoreContext.Provider>
    );
});

// The bar at the foot of a block taller than the cap (#2477): a real button, across the block, that unfolds it and folds it
// again. Its words say what is hidden in the block's own unit; the block's name follows as its description, since a
// companion holds several of them.
export function BlockCapBar({
    open,
    hidden,
    describedBy,
    inert,
    onToggle,
    testId,
}: {
    open: boolean;
    hidden: number;
    describedBy?: string;
    inert?: boolean;
    onToggle: () => void;
    testId?: string;
}) {
    const t = useT();
    const foot = capFoot(open, hidden);
    return (
        <BlockLine
            bottom
            className="mt-cb-cap"
            bar={
                <BlockBar>
                    <BlockBarButton
                        aria-expanded={open}
                        aria-describedby={describedBy}
                        inert={inert}
                        onClick={(e) => {
                            e.stopPropagation();
                            onToggle();
                        }}
                        data-testid={testId ?? "companion-block-cap"}
                    >
                        <span>{t(foot.labelKey, { count: foot.count })}</span>
                        <i className={`fa fa-solid fa-chevron-${foot.chevron}`} aria-hidden="true" />
                    </BlockBarButton>
                </BlockBar>
            }
        />
    );
}

// A tool of the block's bar: the suite's bar button, an icon (or a short text) with its name for assistive technology and
// the popover.
export function BlockTool({
    label,
    onClick,
    onPointerDown,
    disabled,
    pressed,
    children,
    className,
    testId,
    buttonRef,
    marker,
    tip,
    opens,
    expanded,
    busy,
}: {
    label: string;
    onClick: (e: React.MouseEvent<HTMLButtonElement>) => void;
    // The pointer went down on it: the arranging mode's "Detach" is dragged out before it is clicked (#2666).
    onPointerDown?: (e: React.PointerEvent<HTMLButtonElement>) => void;
    disabled?: boolean;
    pressed?: boolean;
    children: React.ReactNode;
    className?: string;
    testId?: string;
    buttonRef?: React.Ref<HTMLButtonElement>;
    // A name the arranging mode finds the tool by, to give it the focus back after a move.
    marker?: string;
    // A popover that says more than the name.
    tip?: string;
    // The tool opens a dialog (#2459): it says so, and whether it is open.
    opens?: { open: boolean };
    // The tool folds and unfolds what its block shows, with no dialog: it says whether that is unfolded.
    expanded?: boolean;
    // What the tool does is under way.
    busy?: boolean;
}) {
    return (
        <BlockBarButton
            ref={buttonRef}
            className={cn("mt-cb-tool", className)}
            aria-label={label}
            data-tip={tip ?? label}
            disabled={disabled}
            aria-pressed={opens == null ? pressed : undefined}
            aria-haspopup={opens != null ? "dialog" : undefined}
            aria-expanded={opens != null ? opens.open : expanded}
            aria-busy={busy || undefined}
            onPointerDown={onPointerDown}
            onClick={(e) => {
                e.stopPropagation();
                onClick(e);
            }}
            data-testid={testId}
            data-arrange={marker}
        >
            {children}
        </BlockBarButton>
    );
}

// A copy tool: the icon turns into a check for two seconds once it copied.
export function CopyTool({ label, onCopy }: { label: string; onCopy: () => void }) {
    const [copied, setCopied] = useState(false);
    const timer = useRef(0);
    useEffect(() => () => window.clearTimeout(timer.current), []);
    return (
        <BlockTool
            label={label}
            onClick={() => {
                if (copied) {
                    return;
                }
                setCopied(true);
                timer.current = window.setTimeout(() => setCopied(false), 2000);
                onCopy();
            }}
            testId="companion-copy"
        >
            <i
                className={makeIconClass(copied ? "check" : "copy", true)}
                data-copied={copied ? "" : undefined}
                aria-hidden="true"
            />
        </BlockTool>
    );
}

export function FootLink({
    children,
    onClick,
    testId,
}: {
    children: React.ReactNode;
    onClick: (e: React.MouseEvent<HTMLButtonElement>) => void;
    testId?: string;
}) {
    return (
        <button type="button" className="mt-cb-foot-link" onClick={onClick} data-testid={testId}>
            {children}
            <i className="fa fa-solid fa-arrow-up-right-from-square" aria-hidden="true" />
        </button>
    );
}
