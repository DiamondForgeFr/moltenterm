// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The shortcut registry (FR-SHELL-042, DS-SHELL-067): every key MoltenTerm answers, with a label and a category, in one
// list read by the shortcuts sheet, the menus and the picker, so the same action shows the same keys everywhere. Keys
// use Wave's notation (keyutil.ts): "Cmd" is Command on macOS and Alt elsewhere. A unit test fails when a global
// binding of Wave's key model has no entry here.
//
// The principle of every key (FR-SHELL-139, #1744): a browser reflex does the same thing at the matching level of the
// interface, a browser window being a view, a browser tab a panel and the address bar the sidebar's top field. A key
// whose browser meaning is not kept (a terminal or the system owns it) is an exception with a reason.

import { isMacOS } from "@/util/platformutil";
import { t } from "../i18n/i18n";
import { hasKey } from "../i18n/i18n-core";
import { PinShortcutLabel } from "../view360/pin-text";

export type ShortcutCategory =
    | "Panels"
    | "Tabs"
    | "Workspaces"
    | "Terminal"
    | "Browser"
    | "Agents"
    | "Review"
    | "Palette and menus";

export const ShortcutCategories: ShortcutCategory[] = [
    "Panels",
    "Tabs",
    "Workspaces",
    "Terminal",
    "Browser",
    "Agents",
    "Review",
    "Palette and menus",
];

// global: the window's key model (keymodel.ts); app: the app menu; terminal, browser, review, palette: the focused view.
export type ShortcutScope = "global" | "app" | "terminal" | "browser" | "review" | "palette";

export type Shortcut = {
    id: string;
    label: string;
    category: ShortcutCategory;
    scope: ShortcutScope;
    // The keys, in Wave's notation; "{1-9}" stands for a digit.
    keys: string;
    // Other keys that do the same, shown after "or".
    alt?: string[];
    // The second step of a chord ("Ctrl:Shift:s" then an arrow).
    then?: string[];
    // The key model's bindings this entry covers, when they differ from keys and alt (digit families).
    bindings?: string[];
    // Extra words the sheet's search matches.
    keywords?: string[];
    macOnly?: boolean;
    // Keys that exist off macOS only (Ctrl+Shift+T as well as Cmd+Shift+T, #512).
    notMac?: boolean;
    // A key a terminal's program or a code editor needs (Ctrl+W deletes a word, Ctrl+L expands the selection, Ctrl+G goes
    // to a line, F6 is htop's sort): bound only while the keyboard focus is in neither (window-keys.ts, #1759).
    outsideTerminalOrEditor?: boolean;
};

export const ShortcutsSheetKey = "Cmd:/";
// On layouts where "/" needs Shift (AZERTY, QWERTZ), the same keys with Shift.
export const ShortcutsSheetAltKey = "Cmd:Shift:/";

function digits(make: (n: number) => string[]): string[] {
    const rtn: string[] = [];
    for (let n = 1; n <= 9; n++) {
        rtn.push(...make(n));
    }
    return rtn;
}

// A browser key on macOS (id) and elsewhere (id-other), the first keys shown and the rest after "or".
function browserShortcuts(id: string, label: string, mac: string[], other: string[], keywords: string[]): Shortcut[] {
    const base = { label, category: "Browser" as ShortcutCategory, scope: "browser" as ShortcutScope, keywords };
    return [
        { ...base, id, keys: mac[0], alt: mac.length > 1 ? mac.slice(1) : undefined, macOnly: true },
        {
            ...base,
            id: `${id}-other`,
            keys: other[0],
            alt: other.length > 1 ? other.slice(1) : undefined,
            notMac: true,
        },
    ];
}

// The direct shortcuts of the new view's favourites (FR-SHELL-089): one per position, ⌥⌘1…⌥⌘4 on macOS, Alt+Shift+1…4
// elsewhere.
export const NewViewFavoriteKeyCount = 4;

export function newViewFavoriteBindings(mac: boolean): string[] {
    const rtn: string[] = [];
    for (let n = 1; n <= NewViewFavoriteKeyCount; n++) {
        rtn.push(mac ? `Cmd:Alt:c{Digit${n}}` : `Cmd:Shift:c{Digit${n}}`);
    }
    return rtn;
}

export const Shortcuts: Shortcut[] = [
    // Panels
    {
        id: "split-right",
        label: "Split right",
        category: "Panels",
        scope: "global",
        keys: "Cmd:d",
        keywords: ["add panel", "new panel", "pane"],
    },
    {
        id: "split-down",
        label: "Split down",
        category: "Panels",
        scope: "global",
        keys: "Shift:Cmd:d",
        keywords: ["add panel", "new panel", "pane"],
    },
    // #677: Cmd-based keys collide (Cmd+Option+D hides the Dock, Ctrl+Cmd+D looks a word up, Cmd is Alt off macOS),
    // so the left and up splits take the Ctrl+Shift family of the panel keys.
    {
        id: "split-left",
        label: "Split left",
        category: "Panels",
        scope: "global",
        keys: "Ctrl:Shift:d",
        keywords: ["add panel", "new panel", "pane"],
    },
    {
        id: "split-up",
        label: "Split up",
        category: "Panels",
        scope: "global",
        keys: "Ctrl:Shift:e",
        keywords: ["add panel", "new panel", "pane"],
    },
    {
        id: "split-place",
        label: "Split… (choose the side)",
        category: "Panels",
        scope: "global",
        keys: "Shift:Cmd:s",
        keywords: ["add panel", "new panel", "pane", "split left", "split up", "placement"],
    },
    {
        id: "split-chord",
        label: "Split in a direction",
        category: "Panels",
        scope: "global",
        keys: "Ctrl:Shift:s",
        then: ["ArrowLeft", "ArrowUp", "ArrowRight", "ArrowDown"],
        keywords: ["split left", "split up", "chord"],
    },
    {
        id: "new-panel",
        label: "New panel",
        category: "Panels",
        scope: "global",
        keys: "Cmd:t",
        keywords: ["add panel", "pointer", "beside", "terminal", "web page", "chooser"],
    },
    // #2727: a browser's private window key, at the level of a panel: a web page in a session of its own, in memory.
    // The key was New Window's, which moved to ⌥⌘N (Ctrl+Shift+Alt+N off macOS) in the app menu.
    {
        id: "new-private-page",
        label: "New private page",
        category: "Panels",
        scope: "global",
        keys: "Cmd:Shift:n",
        keywords: ["private", "incognito", "anonymous", "web page", "new panel"],
    },
    {
        id: "new-private-page-ctrl",
        label: "New private page (outside a terminal or editor)",
        category: "Panels",
        scope: "global",
        keys: "Ctrl:Shift:n",
        keywords: ["private", "incognito", "anonymous", "web page", "new panel"],
        notMac: true,
        outsideTerminalOrEditor: true,
    },
    { id: "close-panel", label: "Close the panel", category: "Panels", scope: "global", keys: "Cmd:w" },
    // #1759: off macOS the browser's Ctrl keys beside the Alt ones, wherever a terminal does not need them
    // (FR-SHELL-139 AC8).
    {
        id: "new-panel-ctrl",
        label: "New panel (outside a terminal or editor)",
        category: "Panels",
        scope: "global",
        keys: "Ctrl:t",
        keywords: ["add panel", "new panel", "pointer", "beside", "terminal", "web page", "chooser", "new tab"],
        notMac: true,
        outsideTerminalOrEditor: true,
    },
    {
        id: "close-panel-ctrl",
        label: "Close the panel (outside a terminal or editor)",
        category: "Panels",
        scope: "global",
        keys: "Ctrl:w",
        keywords: ["close tab"],
        notMac: true,
        outsideTerminalOrEditor: true,
    },
    {
        id: "magnify",
        label: "Magnify the panel",
        category: "Panels",
        scope: "global",
        keys: "Cmd:m",
        keywords: ["zoom", "maximize"],
    },
    {
        id: "pin-panel",
        label: PinShortcutLabel,
        category: "Panels",
        scope: "global",
        keys: "Cmd:Shift:p",
        keywords: ["360", "carpet", "fixed zone", "pin beside", "unpin"],
    },
    // #825: "b" for balance, in the Ctrl+Shift family of the panel keys.
    {
        id: "equalize-panels",
        label: "Equalize panel widths",
        category: "Panels",
        scope: "global",
        keys: "Ctrl:Shift:b",
        keywords: ["equalize", "even", "balance", "same width", "columns", "resize"],
    },
    {
        id: "replace-panel",
        label: "Replace the panel with the picker",
        category: "Panels",
        scope: "global",
        keys: "Ctrl:Shift:x",
    },
    {
        id: "focus-direction",
        label: "Focus the panel in a direction",
        category: "Panels",
        scope: "global",
        keys: "Ctrl:Shift:ArrowLeft",
        alt: ["Ctrl:Shift:ArrowUp", "Ctrl:Shift:ArrowRight", "Ctrl:Shift:ArrowDown"],
        keywords: ["navigate", "move focus"],
    },
    {
        id: "focus-direction-vim",
        label: "Focus the panel in a direction (Vim keys)",
        category: "Panels",
        scope: "global",
        keys: "Ctrl:Shift:h",
        alt: ["Ctrl:Shift:j", "Ctrl:Shift:k", "Ctrl:Shift:l"],
        keywords: ["navigate", "move focus"],
    },
    {
        id: "focus-number",
        label: "Focus panel by number",
        category: "Panels",
        scope: "global",
        keys: "Ctrl:Shift:{1-9}",
        bindings: digits((n) => [`Ctrl:Shift:c{Digit${n}}`, `Ctrl:Shift:c{Numpad${n}}`]),
    },
    // 360 view (FR-SHELL-068, FR-SHELL-126): the carpet's previous / next panel, with the keys of a browser's tabs;
    // outside 360 view the keys reach the panel.
    {
        id: "carpet-previous",
        label: "Previous panel on the carpet (360 view)",
        category: "Panels",
        scope: "global",
        keys: "Ctrl:Shift:Tab",
        alt: ["Ctrl:Shift:PageUp"],
        keywords: ["360", "carpet", "scroll", "radar", "tab", "tabs"],
    },
    {
        id: "carpet-next",
        label: "Next panel on the carpet (360 view)",
        category: "Panels",
        scope: "global",
        keys: "Ctrl:Tab",
        alt: ["Ctrl:Shift:PageDown"],
        keywords: ["360", "carpet", "scroll", "radar", "tab", "tabs"],
    },
    // #1759: a panel is a browser tab, so a browser's previous and next tab keys (⌘⌥← ⌘⌥→ in Chrome and Firefox on
    // macOS, Ctrl+PageUp and Ctrl+PageDown everywhere) go to the previous and next panel, in any view and in a terminal
    // too (FR-SHELL-139 AC9).
    {
        id: "previous-panel",
        label: "Previous panel",
        category: "Panels",
        scope: "global",
        keys: "Cmd:Alt:ArrowLeft",
        alt: ["Ctrl:PageUp"],
        keywords: ["tab", "previous tab", "switch panel", "left"],
        macOnly: true,
    },
    {
        id: "previous-panel-other",
        label: "Previous panel",
        category: "Panels",
        scope: "global",
        keys: "Ctrl:PageUp",
        keywords: ["tab", "previous tab", "switch panel", "left"],
        notMac: true,
    },
    {
        id: "next-panel",
        label: "Next panel",
        category: "Panels",
        scope: "global",
        keys: "Cmd:Alt:ArrowRight",
        alt: ["Ctrl:PageDown"],
        keywords: ["tab", "next tab", "switch panel", "right"],
        macOnly: true,
    },
    {
        id: "next-panel-other",
        label: "Next panel",
        category: "Panels",
        scope: "global",
        keys: "Ctrl:PageDown",
        keywords: ["tab", "next tab", "switch panel", "right"],
        notMac: true,
    },
    { id: "refocus", label: "Focus the panel again", category: "Panels", scope: "global", keys: "Cmd:i" },
    {
        id: "connection",
        label: "Change the panel's connection",
        category: "Panels",
        scope: "global",
        keys: "Cmd:g",
        keywords: ["ssh", "remote"],
    },
    {
        id: "search",
        label: "Search in the panel",
        category: "Panels",
        scope: "global",
        keys: "Cmd:f",
        keywords: ["find"],
    },
    // #1759: find next and previous while the focused panel's find bar is open (FR-SHELL-139 AC10). ⌘G is also the
    // connection's key, which it keeps with no find bar open: this entry names the second use without a binding of its
    // own. Off macOS Alt+G is always the connection; Ctrl+G is the shell's in a terminal.
    {
        id: "find-next",
        label: "Find next (while a search bar is open)",
        category: "Panels",
        scope: "global",
        keys: "Cmd:g",
        bindings: [],
        keywords: ["find", "search", "next match"],
        macOnly: true,
    },
    {
        id: "find-previous",
        label: "Find previous (while a search bar is open)",
        category: "Panels",
        scope: "global",
        keys: "Shift:Cmd:g",
        keywords: ["find", "search", "previous match"],
        macOnly: true,
    },
    {
        id: "find-next-ctrl",
        label: "Find next (while a search bar is open, outside a terminal or editor)",
        category: "Panels",
        scope: "global",
        keys: "Ctrl:g",
        keywords: ["find", "search", "next match"],
        notMac: true,
        outsideTerminalOrEditor: true,
    },
    {
        id: "find-previous-ctrl",
        label: "Find previous (while a search bar is open, outside a terminal or editor)",
        category: "Panels",
        scope: "global",
        keys: "Ctrl:Shift:g",
        keywords: ["find", "search", "previous match"],
        notMac: true,
        outsideTerminalOrEditor: true,
    },
    // Tabs
    // The id stays "new-tab" (the menu, the sidebar and the onboarding read it); the action is a new view (#1742: ⌘N).
    { id: "new-tab", label: "New tab", category: "Tabs", scope: "global", keys: "Cmd:n" },
    {
        id: "new-tab-ctrl",
        label: "New view (outside a terminal or editor)",
        category: "Tabs",
        scope: "global",
        keys: "Ctrl:n",
        keywords: ["new view", "new window"],
        notMac: true,
        outsideTerminalOrEditor: true,
    },
    // #1232: a new view already holding favourite 1 to 4 of its chooser (FR-SHELL-089), by key code like ⌥1…⌥9. Off
    // macOS Wave's Cmd is Alt, so ⌥⌘digit would be Alt+digit (a tab) and Ctrl+Alt+digit is the Workspace menu's.
    {
        id: "new-view-favorite",
        label: "New view with favourite 1 to 4",
        category: "Tabs",
        scope: "global",
        keys: `Cmd:Alt:{1-${NewViewFavoriteKeyCount}}`,
        bindings: newViewFavoriteBindings(true),
        keywords: ["new view", "favourite", "favorite", "chooser", "terminal", "web page"],
        macOnly: true,
    },
    {
        id: "new-view-favorite-other",
        label: "New view with favourite 1 to 4",
        category: "Tabs",
        scope: "global",
        keys: `Cmd:Shift:{1-${NewViewFavoriteKeyCount}}`,
        bindings: newViewFavoriteBindings(false),
        keywords: ["new view", "favourite", "favorite", "chooser", "terminal", "web page"],
        notMac: true,
    },
    { id: "close-tab", label: "Close the tab", category: "Tabs", scope: "global", keys: "Cmd:Shift:w" },
    {
        id: "close-tab-ctrl",
        label: "Close the view (outside a terminal or editor)",
        category: "Tabs",
        scope: "global",
        keys: "Ctrl:Shift:w",
        keywords: ["close window", "close view"],
        notMac: true,
        outsideTerminalOrEditor: true,
    },
    // #1744: a browser's reopen key, panels and views in one closing order (FR-SHELL-077, FR-SHELL-139).
    {
        id: "reopen-closed",
        label: "Reopen the last closed panel or view",
        category: "Tabs",
        scope: "global",
        keys: "Cmd:Shift:t",
        keywords: ["undo close", "restore", "closed tab", "closed panel", "closed view", "reopen tab"],
    },
    {
        id: "reopen-closed-ctrl",
        label: "Reopen the last closed panel or view",
        category: "Tabs",
        scope: "global",
        keys: "Ctrl:Shift:t",
        keywords: ["undo close", "restore", "closed tab", "closed panel", "closed view", "reopen tab"],
        notMac: true,
    },
    // #1744: with the focus in a browser panel's page or on its controls ⌘[ and ⌘] are Back and Forward (the Browser
    // entries below); ⌘⇧[ and ⌘⇧] switch views everywhere.
    {
        id: "next-tab",
        label: "Next view (Forward in a web page)",
        category: "Tabs",
        scope: "global",
        keys: "Cmd:]",
        alt: ["Shift:Cmd:]"],
        keywords: ["next tab", "switch view"],
    },
    {
        id: "previous-tab",
        label: "Previous view (Back in a web page)",
        category: "Tabs",
        scope: "global",
        keys: "Cmd:[",
        alt: ["Shift:Cmd:["],
        keywords: ["previous tab", "switch view"],
    },
    // #1744: ⌘1…9 stay with the views, the sidebar's list being the row of tabs; panels keep Ctrl+Shift+1…9
    // (FR-SHELL-139).
    {
        id: "tab-number",
        label: "Go to view by number",
        category: "Tabs",
        scope: "global",
        keys: "Cmd:{1-9}",
        bindings: digits((n) => [`Cmd:${n}`]),
    },
    { id: "rename-tab", label: "Rename the tab", category: "Tabs", scope: "global", keys: "F2" },
    // #1652: the view on screen, temporary ↔ pinned in its workspace. ⌘ on macOS, Ctrl elsewhere (Wave's Cmd is Alt
    // there); "o" is free in both families, "k" and "p" are taken (the palette, the 360 pin, Ctrl+Shift+K's focus).
    {
        id: "keep-view",
        label: "Pin the view in this workspace, or unpin it",
        category: "Tabs",
        scope: "global",
        keys: "Cmd:Shift:o",
        keywords: ["pin", "unpin", "keep", "view"],
        macOnly: true,
    },
    {
        id: "keep-view-other",
        label: "Pin the view in this workspace, or unpin it",
        category: "Tabs",
        scope: "global",
        keys: "Ctrl:Shift:o",
        keywords: ["pin", "unpin", "keep", "view"],
        notMac: true,
    },
    // Workspaces
    // #1183: the workspace sidebar (FR-SHELL-079); an editor keeps the key for save.
    {
        id: "toggle-sidebar",
        label: "Hide or show the sidebar",
        category: "Workspaces",
        scope: "global",
        keys: "Cmd:s",
        keywords: ["sidebar", "hide", "show", "workspace"],
    },
    // #1187: the sidebar's top field (FR-SHELL-083); with the sidebar off ⌘L stays the page's address bar. ⌘L only:
    // ⌘K stays the terminal's clear (#1219).
    {
        id: "top-field",
        label: "Search, go to, open an address",
        category: "Workspaces",
        scope: "global",
        keys: "Cmd:l",
        keywords: ["top field", "search", "address", "url", "omnibox", "go to", "palette"],
    },
    // #1759: the browsers' Ctrl+L (off macOS) and F6 reach the address bar, here the top field, wherever a terminal does
    // not need them (FR-SHELL-139 AC8).
    {
        id: "top-field-ctrl",
        label: "Search, go to, open an address (outside a terminal or editor)",
        category: "Workspaces",
        scope: "global",
        keys: "Ctrl:l",
        alt: ["F6"],
        keywords: ["top field", "search", "address", "url", "omnibox", "go to", "palette"],
        notMac: true,
        outsideTerminalOrEditor: true,
    },
    {
        id: "top-field-f6",
        label: "Search, go to, open an address (outside a terminal or editor)",
        category: "Workspaces",
        scope: "global",
        keys: "F6",
        keywords: ["top field", "search", "address", "url", "omnibox", "go to", "palette"],
        macOnly: true,
        outsideTerminalOrEditor: true,
    },
    {
        id: "workspace-number",
        label: "Switch to workspace by number",
        category: "Workspaces",
        scope: "app",
        keys: "Ctrl:Alt:{1-9}",
        notMac: true,
    },
    // #1186: ⌥1…⌥9 from the sidebar's bottom bar (FR-SHELL-082); off macOS Alt+digit is the tab's. #1345: one shortcut
    // per platform, so the menu shows ⌥1…⌥9 on macOS (emain-menu.ts) and this entry is that one's.
    {
        id: "workspace-jump",
        label: "Switch to workspace by number",
        category: "Workspaces",
        scope: "global",
        keys: "Alt:{1-9}",
        bindings: digits((n) => [`Alt:c{Digit${n}}`]),
        keywords: ["workspace", "switch", "dots", "sidebar"],
        macOnly: true,
    },
    // Terminal
    { id: "term-clear", label: "Clear the terminal", category: "Terminal", scope: "terminal", keys: "Cmd:k" },
    {
        id: "term-copy-plain",
        label: "Copy the plain selection",
        category: "Terminal",
        scope: "terminal",
        keys: "Cmd:Shift:c",
        macOnly: true,
    },
    { id: "term-copy", label: "Copy the selection", category: "Terminal", scope: "terminal", keys: "Ctrl:Shift:c" },
    { id: "term-paste", label: "Paste", category: "Terminal", scope: "terminal", keys: "Ctrl:Shift:v" },
    {
        id: "term-scroll",
        label: "Scroll a page up or down",
        category: "Terminal",
        scope: "terminal",
        keys: "Shift:PageUp",
        alt: ["Shift:PageDown"],
    },
    {
        id: "term-ends",
        label: "Scroll to the top or the bottom",
        category: "Terminal",
        scope: "terminal",
        keys: "Shift:Home",
        alt: ["Shift:End"],
    },
    {
        id: "multi-input",
        label: "Type in every terminal of the tab",
        category: "Terminal",
        scope: "global",
        keys: "Ctrl:Shift:i",
        keywords: ["multi-input", "broadcast"],
    },
    // Review: in the Review tab's diff, on selected lines (FR-REV-003)
    {
        id: "review-ask",
        label: "Ask the AI about the selected lines",
        category: "Review",
        scope: "review",
        keys: "Alt:a",
        keywords: ["review", "question", "explain"],
    },
    {
        id: "review-comment",
        label: "Comment the selected lines",
        category: "Review",
        scope: "review",
        keys: "Alt:c",
        keywords: ["review", "comment"],
    },
    // Browser
    { id: "browser-close-tab", label: "Close the browser tab", category: "Browser", scope: "browser", keys: "Cmd:w" },
    // #1722: the usual browser keys, which win over the window's while the page has the focus (browser-keys.ts). ⌘ on
    // macOS; elsewhere Ctrl, and Alt with the arrows, as browsers do (Wave's Cmd is Alt there).
    ...browserShortcuts("browser-reload", "Reload the page", ["Cmd:r", "F5"], ["Ctrl:r", "F5"], ["refresh"]),
    ...browserShortcuts(
        "browser-hard-reload",
        "Reload ignoring the cache",
        ["Cmd:Shift:r", "Shift:F5"],
        ["Ctrl:Shift:r", "Ctrl:F5", "Shift:F5"],
        ["refresh", "cache"]
    ),
    ...browserShortcuts("browser-back", "Previous page", ["Cmd:[", "Cmd:ArrowLeft"], ["Alt:ArrowLeft"], ["back"]),
    ...browserShortcuts("browser-forward", "Next page", ["Cmd:]", "Cmd:ArrowRight"], ["Alt:ArrowRight"], ["forward"]),
    ...browserShortcuts("browser-find", "Find in the page", ["Cmd:f"], ["Ctrl:f"], ["find", "search"]),
    ...browserShortcuts("browser-zoom-in", "Zoom in on the page", ["Cmd:+", "Cmd:="], ["Ctrl:+", "Ctrl:="], ["zoom"]),
    ...browserShortcuts("browser-zoom-out", "Zoom out of the page", ["Cmd:-"], ["Ctrl:-"], ["zoom"]),
    ...browserShortcuts("browser-zoom-reset", "Actual size of the page", ["Cmd:0"], ["Ctrl:0"], ["zoom", "100"]),
    ...browserShortcuts("browser-address", "Go to the address bar", ["Cmd:l"], ["Ctrl:l"], ["url"]),
    ...browserShortcuts("browser-stop", "Stop loading the page", ["Escape"], ["Escape"], ["stop"]),
    // #2310 (FR-BRW-022): the page's developer tools, docked below it; Ctrl+Shift+I off macOS wins over the terminals'
    // multi-input while a web page panel has the focus.
    ...browserShortcuts(
        "browser-inspect",
        "Inspect the page",
        ["Cmd:Alt:i"],
        ["Ctrl:Shift:i"],
        ["devtools", "developer tools", "inspector", "console", "network"]
    ),
    // #2327, #2422 (FR-BRW-017): comment on the version's live page and send the comments to an agent.
    ...browserShortcuts(
        "browser-annotate",
        "Comment on the page",
        ["Cmd:Shift:a"],
        ["Ctrl:Shift:a"],
        ["comment", "annotate", "zones", "capture", "feedback", "draw", "markup"]
    ),
    // Agents
    {
        id: "companion",
        label: "Agent companion",
        category: "Agents",
        scope: "global",
        keys: "Cmd:Shift:j",
        keywords: ["companion"],
    },
    // #3068: the switch of a terminal that runs an agent MoltenTerm reads, Terminal or Conversation. "y" is free in both
    // families (the conversation is the thing you read; "c" and "v" are copy and paste).
    {
        id: "conversation-toggle",
        label: "Show the terminal or the conversation",
        category: "Agents",
        scope: "global",
        keys: "Cmd:Shift:y",
        keywords: ["conversation", "terminal", "chat", "switch", "look", "session"],
        macOnly: true,
    },
    {
        id: "conversation-toggle-other",
        label: "Show the terminal or the conversation",
        category: "Agents",
        scope: "global",
        keys: "Ctrl:Shift:y",
        keywords: ["conversation", "terminal", "chat", "switch", "look", "session"],
        notMac: true,
    },
    // Palette and menus
    { id: "palette", label: "Command palette", category: "Palette and menus", scope: "global", keys: "Cmd:Shift:k" },
    {
        id: "command-panel",
        label: "The focused panel's commands",
        category: "Palette and menus",
        scope: "global",
        keys: "Cmd:.",
        keywords: ["settings", "gear", "options", "panel menu", "command panel"],
    },
    {
        id: "shortcuts",
        label: "Show the shortcuts on screen",
        category: "Palette and menus",
        scope: "global",
        keys: ShortcutsSheetKey,
        alt: [ShortcutsSheetAltKey],
        keywords: ["keys", "help", "cheat sheet", "keyboard shortcuts", "overlay", "hold"],
    },
    {
        id: "escape",
        label: "Close a dialog or the search",
        category: "Palette and menus",
        scope: "global",
        keys: "Escape",
    },
    {
        id: "palette-right",
        label: "Open the palette's entry to the right",
        category: "Palette and menus",
        scope: "palette",
        keys: "Tab",
    },
];

// The label and category the sheet shows, in the interface language: the registry keeps its English text as data
// (ids and categories are compared), translated where shown.
export function shortcutDisplayLabel(s: Shortcut): string {
    const key = `shortcuts.items.${s.id}`;
    return hasKey(key) ? t(key) : s.label;
}

export function shortcutCategoryLabel(category: ShortcutCategory): string {
    const key = `shortcuts.categories.${category.toLowerCase().replace(/[^a-z]+/g, "")}`;
    return hasKey(key) ? t(key) : category;
}

export function findShortcut(id: string): Shortcut {
    return Shortcuts.find((s) => s.id === id);
}

// The key model's bindings an entry covers: its own keys, the alternatives, or the digit family it names.
export function shortcutBindings(s: Shortcut): string[] {
    return s.bindings ?? [s.keys, ...(s.alt ?? [])];
}

// Shortcuts that apply on this platform.
export function platformShortcuts(mac = isMacOS()): Shortcut[] {
    return Shortcuts.filter((s) => (mac ? !s.notMac : !s.macOnly));
}

// Wave's modifier order in a key description does not matter ("Shift:Cmd:d" is "Cmd:Shift:d"): compare them sorted.
export function normalizeKeys(keys: string): string {
    const parts = (keys ?? "").split(":");
    const key = parts.pop();
    return [...parts.sort(), key].join(":");
}
