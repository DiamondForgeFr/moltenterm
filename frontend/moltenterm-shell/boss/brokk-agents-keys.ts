// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The keyboard of the Agents panel's tree (FR-BOSS-009, AC129, #2091): the visible lines, in order, are one list with one
// tab stop; the arrows move through it, Right opens and Left folds or goes up to the parent, Enter goes to the agent's view.
// Pure over a description of the lines, so the rules are tested without a document.

// The keys of the lines: a workspace's, an agent's and a sub-agent's never meet.
export const wsKey = (id: string) => `ws:${id}`;
export const agentKey = (key: string) => `a:${key}`;
export const subKey = (key: string) => `s:${key}`;

export type TreeItem = {
    key: string;
    kind: "ws" | "agent" | "sub";
    // The key of the line this one sits under, "" for a workspace.
    parent: string;
    expandable: boolean;
    expanded: boolean;
};

export type TreeMove =
    | { kind: "none" }
    | { kind: "focus"; key: string }
    | { kind: "toggle"; key: string; open: boolean }
    | { kind: "go"; key: string };

const None: TreeMove = { kind: "none" };

export function treeMove(items: readonly TreeItem[], activeKey: string, key: string): TreeMove {
    const at = items.findIndex((i) => i.key === activeKey);
    if (items.length === 0) {
        return None;
    }
    const item = at < 0 ? null : items[at];
    const focusAt = (index: number): TreeMove => {
        const target = items[Math.max(0, Math.min(items.length - 1, index))];
        return target.key === activeKey ? None : { kind: "focus", key: target.key };
    };
    switch (key) {
        case "ArrowDown":
            return focusAt(at < 0 ? 0 : at + 1);
        case "ArrowUp":
            return focusAt(at < 0 ? 0 : at - 1);
        case "Home":
            return focusAt(0);
        case "End":
            return focusAt(items.length - 1);
        case "ArrowRight":
            if (item == null || !item.expandable) {
                return None;
            }
            if (!item.expanded) {
                return { kind: "toggle", key: item.key, open: true };
            }
            return items[at + 1]?.parent === item.key ? { kind: "focus", key: items[at + 1].key } : None;
        case "ArrowLeft": {
            if (item == null) {
                return None;
            }
            if (item.expandable && item.expanded) {
                return { kind: "toggle", key: item.key, open: false };
            }
            return item.parent !== "" && items.some((i) => i.key === item.parent)
                ? { kind: "focus", key: item.parent }
                : None;
        }
        case "Enter":
        case " ":
            if (item == null) {
                return None;
            }
            if (item.kind === "ws") {
                return { kind: "toggle", key: item.key, open: !item.expanded };
            }
            return { kind: "go", key: item.key };
        default:
            return None;
    }
}

// The key that opens the search from anywhere in the panel, unless the keyboard is already in a field (or a terminal).
export function opensSearch(
    event: { key: string; ctrlKey?: boolean; metaKey?: boolean; altKey?: boolean; isComposing?: boolean },
    typing: boolean
): boolean {
    return (
        event.key === "/" && !event.ctrlKey && !event.metaKey && !event.altKey && event.isComposing !== true && !typing
    );
}
