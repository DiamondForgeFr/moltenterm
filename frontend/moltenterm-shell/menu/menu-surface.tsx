// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

import {
    autoUpdate,
    flip,
    FloatingFocusManager,
    FloatingNode,
    FloatingPortal,
    FloatingTree,
    offset,
    safePolygon,
    shift,
    size,
    useClick,
    useFloatingNodeId,
    useFloatingParentNodeId,
    useFloatingTree,
    useHover,
    useInteractions,
    useListNavigation,
    useTypeahead,
} from "@floating-ui/react";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { FaviconMark } from "../favicon/favicon-mark";
import { useFloatingInPlace } from "../floating-in-place";
import { t } from "../i18n/i18n";
import { StatusDot } from "../suite/labels";
import { actionableMenuItem, layoutMenuItems, menuItemRole, menuLabel, shortcutLabel } from "./menu-model";
import { menuDisplayLabel } from "./menu-text";
import "./menu.css";

type MenuProps = {
    items: ContextMenuItem[];
    point?: { x: number; y: number };
    item?: ContextMenuItem;
    parentProps?: Record<string, any>;
    parentRef?: (element: HTMLElement) => void;
    onSelect: (item: ContextMenuItem) => void;
    onCancel: () => void;
    portalRoot?: HTMLElement;
    // Opened from the keyboard: the first row is focused; from the pointer, no row is active until it moves.
    keyboard?: boolean;
    // Option held: the Developer section shows.
    developer?: boolean;
};
function MenuBranch({
    items,
    point,
    item,
    parentProps,
    parentRef,
    onSelect,
    onCancel,
    portalRoot,
    keyboard,
    developer,
}: MenuProps) {
    const parentId = useFloatingParentNodeId();
    const nested = parentId != null;
    const tree = useFloatingTree();
    const nodeId = useFloatingNodeId();
    const [open, setOpen] = useState(!nested);
    const [activeIndex, setActiveIndex] = useState<number>(null);
    // A submenu opened with → or Enter focuses its first row; one opened by hovering its parent row does not.
    const keyOpened = useRef(false);
    useEffect(() => {
        const closeSibling = (event: { parentId: string; nodeId: string }) => {
            if (event.parentId === parentId && event.nodeId !== nodeId) setOpen(false);
        };
        tree?.events.on("menuopen", closeSibling);
        return () => tree?.events.off("menuopen", closeSibling);
    }, [tree, parentId, nodeId]);
    useEffect(() => {
        if (nested && open) tree?.events.emit("menuopen", { parentId, nodeId });
    }, [tree, parentId, nodeId, nested, open]);
    const listRef = useRef<Array<HTMLElement>>([]);
    const labelsRef = useRef<Array<string>>([]);
    const visible = useMemo(() => layoutMenuItems(items, { developer }), [items, developer]);
    const visibleRef = useRef(visible);
    visibleRef.current = visible;
    // Keyed by content, not position: the Developer rows appearing must not hand one row's state to another.
    const keys = useMemo(() => {
        const seen = new Map<string, number>();
        return visible.map((entry) => {
            const base = `${entry.type ?? "normal"}:${menuLabel(entry)}`;
            const count = seen.get(base) ?? 0;
            seen.set(base, count + 1);
            return `${base}:${count}`;
        });
    }, [visible]);
    const lastKeys = useRef(keys);
    useLayoutEffect(() => {
        const previous = lastKeys.current;
        lastKeys.current = keys;
        if (previous === keys || activeIndex == null) return;
        const moved = keys.indexOf(previous[activeIndex]);
        setActiveIndex(moved < 0 ? null : moved);
    }, [keys]);
    labelsRef.current = visible.map((entry) => (actionableMenuItem(entry) ? menuDisplayLabel(entry) : null));
    const { refs, floatingStyles, context, isPositioned } = useFloatingInPlace({
        nodeId,
        open,
        onOpenChange: setOpen,
        placement: nested ? "right-start" : "bottom-start",
        strategy: "fixed",
        whileElementsMounted: autoUpdate,
        middleware: [
            offset(nested ? -2 : 2),
            flip({ padding: 8 }),
            shift({ padding: 8, crossAxis: true }),
            size({
                padding: 8,
                apply({ availableHeight, availableWidth, elements }) {
                    Object.assign(elements.floating.style, {
                        maxHeight: `${availableHeight}px`,
                        maxWidth: `${availableWidth}px`,
                    });
                },
            }),
        ],
    });
    useLayoutEffect(() => {
        if (!point) return;
        refs.setPositionReference({
            getBoundingClientRect: () => ({
                x: point.x,
                y: point.y,
                top: point.y,
                left: point.x,
                right: point.x,
                bottom: point.y,
                width: 0,
                height: 0,
                toJSON: () => ({}),
            }),
        });
    }, [point, refs]);
    const mountPanel = useCallback((element: HTMLDivElement) => refs.setFloating(element), [refs]);
    // Only when the menu opens: Option showing the Developer rows must not move the active row back to the top.
    useLayoutEffect(() => {
        if (!open || !isPositioned) return;
        const fromKeys = nested ? keyOpened.current : keyboard;
        const first = visibleRef.current.findIndex(actionableMenuItem);
        const index = fromKeys && first >= 0 ? first : null;
        setActiveIndex(index);
        const target = (index != null ? listRef.current[index] : null) ?? refs.floating.current;
        target?.focus({ preventScroll: true });
    }, [open, isPositioned, refs]);
    const hover = useHover(context, {
        enabled: nested && item?.enabled !== false,
        delay: { open: 150 },
        handleClose: safePolygon({ blockPointerEvents: false }),
    });
    const click = useClick(context, { enabled: nested && item?.enabled !== false, event: "mousedown", toggle: false });
    const navigation = useListNavigation(context, {
        listRef,
        activeIndex,
        onNavigate: setActiveIndex,
        nested,
        loop: true,
        orientation: "vertical",
        disabledIndices: visible.flatMap((entry, i) => (actionableMenuItem(entry) ? [] : [i])),
    });
    const typeahead = useTypeahead(context, { listRef: labelsRef, activeIndex, onMatch: setActiveIndex });
    const { getReferenceProps, getFloatingProps, getItemProps } = useInteractions([
        hover,
        click,
        navigation,
        typeahead,
    ]);
    useEffect(() => {
        if (open && activeIndex != null) listRef.current[activeIndex]?.scrollIntoView({ block: "nearest" });
    }, [open, activeIndex]);
    const close = () => {
        if (nested) {
            setOpen(false);
            (refs.domReference.current as HTMLElement)?.focus();
        } else onCancel();
    };
    return (
        <FloatingNode id={nodeId}>
            {nested && (
                <button
                    {...getReferenceProps({
                        ...parentProps,
                        onKeyDown(event: React.KeyboardEvent) {
                            if (["ArrowRight", "Enter", " "].includes(event.key)) keyOpened.current = true;
                            parentProps?.onKeyDown?.(event);
                        },
                        onPointerEnter(event: React.PointerEvent) {
                            keyOpened.current = false;
                            parentProps?.onPointerEnter?.(event);
                        },
                        onMouseDown(event: React.MouseEvent) {
                            keyOpened.current = false;
                            parentProps?.onMouseDown?.(event);
                        },
                    })}
                    ref={(element) => {
                        refs.setReference(element);
                        parentRef?.(element);
                    }}
                    type="button"
                    className="molten-menu-item cursor-pointer"
                    role={menuItemRole(item)}
                    aria-haspopup="menu"
                    aria-expanded={open}
                    disabled={item.enabled === false}
                    data-context-menu-item={menuLabel(item)}
                >
                    <MenuItemContent item={item} submenu />
                </button>
            )}
            {open && (
                <FloatingPortal root={portalRoot} preserveTabOrder={false}>
                    <FloatingFocusManager context={context} modal={false} initialFocus={-1} returnFocus={false}>
                        <div
                            {...getFloatingProps({
                                onKeyDown(event: React.KeyboardEvent) {
                                    event.stopPropagation();
                                    if (event.key === "Escape" || (nested && event.key === "ArrowLeft")) {
                                        event.preventDefault();
                                        close();
                                    }
                                    if (event.key === "Tab") {
                                        event.preventDefault();
                                        onCancel();
                                    }
                                },
                            })}
                            ref={mountPanel}
                            style={floatingStyles}
                            className="molten-menu"
                            role="menu"
                            tabIndex={-1}
                            aria-label={item ? menuDisplayLabel(item) : t("menu.contextMenu")}
                        >
                            {visible.map((entry, index) => {
                                if (entry.type === "separator")
                                    return <div key={keys[index]} className="molten-menu-separator" role="separator" />;
                                if (entry.type === "header")
                                    return (
                                        <div key={keys[index]} className="molten-menu-header" role="presentation">
                                            {menuDisplayLabel(entry)}
                                        </div>
                                    );
                                const props = getItemProps({
                                    tabIndex: activeIndex === index ? 0 : -1,
                                    onFocus: () => setActiveIndex(index),
                                });
                                const ref = (element: HTMLElement) => {
                                    listRef.current[index] = element;
                                };
                                if (layoutMenuItems(entry.submenu, { developer }).length)
                                    return (
                                        <MenuBranch
                                            key={keys[index]}
                                            items={entry.submenu}
                                            item={entry}
                                            parentProps={props}
                                            parentRef={ref}
                                            onSelect={onSelect}
                                            onCancel={onCancel}
                                            portalRoot={portalRoot}
                                            developer={developer}
                                        />
                                    );
                                return (
                                    <button
                                        {...props}
                                        key={keys[index]}
                                        ref={ref}
                                        type="button"
                                        className="molten-menu-item cursor-pointer"
                                        role={menuItemRole(entry)}
                                        disabled={entry.enabled === false}
                                        aria-checked={
                                            entry.type === "checkbox" || entry.type === "radio"
                                                ? !!entry.checked
                                                : undefined
                                        }
                                        data-context-menu-item={menuLabel(entry)}
                                        data-tip={entry.tooltip || undefined}
                                        data-destructive={entry.destructive || undefined}
                                        data-note={entry.note || undefined}
                                        onClick={() => onSelect(entry)}
                                    >
                                        <MenuItemContent item={entry} />
                                    </button>
                                );
                            })}
                        </div>
                    </FloatingFocusManager>
                </FloatingPortal>
            )}
        </FloatingNode>
    );
}
function MenuItemContent({ item, submenu }: { item: ContextMenuItem; submenu?: boolean }) {
    return (
        <>
            <span className="molten-menu-icon" aria-hidden="true">
                {item.checked ? (
                    item.type === "radio" ? (
                        "●"
                    ) : (
                        "✓"
                    )
                ) : item.dot ? (
                    <StatusDot state={item.dot} />
                ) : item.iconImage ? (
                    <FaviconMark url={item.iconImage} dark={item.iconImageDark} />
                ) : item.icon ? (
                    <i className={`fa fa-${item.icon}`} />
                ) : null}
            </span>
            <span className="molten-menu-label" data-inline={item.hint ? "" : undefined}>
                <span>{menuDisplayLabel(item)}</span>
                {item.hint && <span className="molten-menu-hint">{item.hint}</span>}
                {item.sublabel && <span className="molten-menu-sublabel">{item.sublabel}</span>}
            </span>
            {item.trail && <span className="molten-menu-trail">{item.trail}</span>}
            <span className="molten-menu-shortcut">{shortcutLabel(item.accelerator)}</span>
            {submenu && (
                <span aria-hidden="true" className="molten-menu-chevron">
                    ›
                </span>
            )}
        </>
    );
}
export function MenuSurface(props: MenuProps) {
    return (
        <FloatingTree>
            <MenuBranch {...props} />
        </FloatingTree>
    );
}
