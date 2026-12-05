// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The suite's tips, pure (FR-SHELL-018, #2455, #2642): which element asks for one, what it says, how it is placed. An
// element names its hover text with data-tip instead of a native title, and one host mounted at the app's root
// (tips.tsx) draws it for every surface. The host never reads anything else, so a component only says its words.
//
// A tip opens only when it adds something to what the element shows: its text is cut on screen, or it says more than the
// element does (a full path, an exact date, the name of an action on an icon). tipAdds decides.

// The text of an element's tip. A line break starts a new line in it.
export const TipAttr = "data-tip";

// A figure of the tip's text that takes a colour of its own (#2473: the session ring's share, in the ring's colour): the
// text to colour, which the tip finds in the element's data-tip, and the colour.
export const TipAccentAttr = "data-tip-accent";
export const TipAccentColourAttr = "data-tip-accent-colour";

// Where the tip stands against its element ("top" by default, flipped when there is no room).
export const TipPlacementAttr = "data-tip-placement";

// A part of the page (a panel) the tips of the elements inside it stay inside, instead of the page's edge.
export const TipBoundaryAttr = "data-tip-boundary";

// The part that holds the element, which its tip stands against instead of the element itself (the buttons of a tray: the
// tip stands beside the tray, not on its edge). A selector, matched from the element up.
export const TipAnchorAttr = "data-tip-anchor";

// An element whose popover another host draws (the companion's pasted images): the tip of an element above it is not
// served from below it.
export const TipOwnAttr = "data-tip-own";

// What a drag of a block dispatches on the document when it starts (#2459): an open tip closes, as it does on a press,
// since the pointer that carries the block was never pressed on the element the tip describes.
export const CloseTipsEvent = "mt-companion-tips-close";

// Opens after a pause when the pointer rests on an element, sooner when the keyboard focuses it.
export const HoverDelayMs = 350;
export const FocusDelayMs = 120;

export const TipPlacements = [
    ...["top", "bottom", "left", "right"],
    ...["top-start", "top-end", "bottom-start", "bottom-end"],
    ...["left-start", "left-end", "right-start", "right-end"],
] as const;

export type TipPlacement = (typeof TipPlacements)[number];

export type TipAccent = { text: string; colour: string };

export type TextTip = {
    kind: "text";
    element: HTMLElement;
    text: string;
    accent?: TipAccent;
    placement?: TipPlacement;
    boundary?: HTMLElement;
    anchor?: HTMLElement;
};

// The figure an element asks the tip to colour, none when it names no text or no colour.
export function tipAccentOf(element: Element): TipAccent {
    const text = element.getAttribute(TipAccentAttr);
    const colour = element.getAttribute(TipAccentColourAttr);
    return text && colour ? { text, colour } : undefined;
}

// A tip's text in the parts the tip draws: what comes before the accent, the accent, what follows. The first
// occurrence of the accent is the one coloured; a text that does not hold it is one part.
export function tipParts(text: string, accent: TipAccent): string[] {
    const at = accent == null ? -1 : text.indexOf(accent.text);
    if (at < 0) {
        return [text];
    }
    return [text.slice(0, at), accent.text, text.slice(at + accent.text.length)];
}

export function tipPlacementOf(element: Element): TipPlacement {
    const placement = element.getAttribute(TipPlacementAttr) as TipPlacement;
    return TipPlacements.includes(placement) ? placement : undefined;
}

// The part an element asks its tip to stand against, none when it names none, or one that holds nothing.
export function tipAnchorOf(element: Element): HTMLElement {
    const selector = element.getAttribute(TipAnchorAttr);
    if (!selector) {
        return undefined;
    }
    try {
        return (element.closest(selector) as HTMLElement) ?? undefined;
    } catch {
        return undefined;
    }
}

export function elementOf(node: EventTarget): Element {
    if (node == null) {
        return null;
    }
    if (typeof (node as Element).closest === "function") {
        return node as Element;
    }
    return (node as Node).parentElement ?? null;
}

// The text an element shows, without what only a screen reader gets.
function visibleTextOf(element: Element): string {
    if (typeof element.querySelector !== "function" || element.querySelector(".sr-only") == null) {
        return element.textContent ?? "";
    }
    const copy = element.cloneNode(true) as Element;
    copy.querySelectorAll(".sr-only").forEach((hidden) => hidden.remove());
    return copy.textContent ?? "";
}

// Whitespace and the brackets of a placeholder do not tell a text from what the element shows ("[Image #2]" shows as
// the chip "Image #2").
function plain(text: string): string {
    return text.replace(/[\s[\]]+/g, "");
}

// tipRepeats: every line of the tip's text is already in the text the element shows.
export function tipRepeats(shown: string, tip: string): boolean {
    const visible = plain(shown ?? "");
    const lines = (tip ?? "")
        .split("\n")
        .map(plain)
        .filter((line) => line !== "");
    return lines.length > 0 && lines.every((line) => visible.includes(line));
}

const MaxClipChecks = 200;

function clippedBox(element: Element): boolean {
    if (element.scrollWidth <= element.clientWidth + 1 && element.scrollHeight <= element.clientHeight + 1) {
        return false;
    }
    if (typeof getComputedStyle !== "function") {
        return true;
    }
    const style = getComputedStyle(element);
    return style.overflowX !== "visible" || style.overflowY !== "visible";
}

// isClipped: the element, or something inside it, shows less than its text: an ellipsis, a clamped line count.
export function isClipped(element: Element): boolean {
    if (clippedBox(element)) {
        return true;
    }
    const inside = typeof element.querySelectorAll === "function" ? Array.from(element.querySelectorAll("*")) : [];
    return inside.slice(0, MaxClipChecks).some(clippedBox);
}

// tipAdds: the tip is worth opening. It repeats nothing the element already shows in full.
export function tipAdds(element: Element, text: string): boolean {
    return !tipRepeats(visibleTextOf(element), text) || isClipped(element);
}

const TipSelector = `[${TipAttr}], [${TipOwnAttr}]`;

// tipClaimed: the nearest element at or above a node that has a tip of its own, or says another host draws it, is of the
// second kind. The pointer on it leaves the tips of the elements around it.
export function tipClaimed(node: EventTarget): boolean {
    return elementOf(node)?.closest(TipSelector)?.getAttribute(TipOwnAttr) != null;
}

// tipTargetOf is what the nearest element at or above a node asks to show, null when none asks. A tip that adds nothing
// to its element is passed over: the next element above that has one that adds is asked instead. An element another host
// draws for (data-tip-own) ends the search: what is above it is not its tip.
export function tipTargetOf(node: EventTarget, adds = tipAdds): TextTip {
    let element = elementOf(node)?.closest(TipSelector) as HTMLElement;
    while (element != null) {
        if (element.getAttribute(TipOwnAttr) != null) {
            return null;
        }
        const text = element.getAttribute(TipAttr);
        if (text && adds(element, text)) {
            const target: TextTip = { kind: "text", element, text };
            const accent = tipAccentOf(element);
            if (accent != null) {
                target.accent = accent;
            }
            const placement = tipPlacementOf(element);
            if (placement != null) {
                target.placement = placement;
            }
            const boundary = element.closest(`[${TipBoundaryAttr}]`) as HTMLElement;
            if (boundary != null) {
                target.boundary = boundary;
            }
            const anchor = tipAnchorOf(element);
            if (anchor != null) {
                target.anchor = anchor;
            }
            return target;
        }
        element = element.parentElement?.closest(TipSelector) as HTMLElement;
    }
    return null;
}

export type TipRect = {
    x: number;
    y: number;
    width: number;
    height: number;
    top: number;
    right: number;
    bottom: number;
    left: number;
};

// The box a tip about an element stands on (#2458). An element with `display: contents` (a row of the usage grid, whose
// cells are the grid's own) has no box: its rectangle is empty and sits at the page's corner, where the tip about the row
// stood. It stands on the union of the boxes of what the element holds instead. null: nothing to stand on.
export function contentsRect(
    element: Element,
    displayOf: (e: Element) => string = (e) => getComputedStyle(e).display
): TipRect {
    const boxes: DOMRect[] = [];
    const collect = (parent: Element) => {
        for (const child of Array.from(parent.children)) {
            if (displayOf(child) === "contents") {
                collect(child);
                continue;
            }
            const r = child.getBoundingClientRect();
            if (r.width > 0 || r.height > 0) {
                boxes.push(r);
            }
        }
    };
    collect(element);
    if (boxes.length === 0) {
        return null;
    }
    const left = Math.min(...boxes.map((r) => r.left));
    const top = Math.min(...boxes.map((r) => r.top));
    const right = Math.max(...boxes.map((r) => r.right));
    const bottom = Math.max(...boxes.map((r) => r.bottom));
    return { x: left, y: top, width: right - left, height: bottom - top, top, right, bottom, left };
}

// An element the tip still has something to stand on: it is in the page and has a box, or holds some (display: contents).
export function tipStandsOn(
    element: Element,
    displayOf: (e: Element) => string = (e) => getComputedStyle(e).display
): boolean {
    if (!element.isConnected) {
        return false;
    }
    if (displayOf(element) === "contents") {
        return contentsRect(element, displayOf) != null;
    }
    return element.getClientRects().length > 0;
}

// The element names the tip that describes it while it is open, next to what it already names it with.
export function describe(element: Element, id: string) {
    const current = (element.getAttribute("aria-describedby") ?? "").split(/\s+/).filter((s) => !!s && s !== id);
    element.setAttribute("aria-describedby", [...current, id].join(" "));
}

export function undescribe(element: Element, id: string) {
    const rest = (element.getAttribute("aria-describedby") ?? "").split(/\s+/).filter((s) => !!s && s !== id);
    if (rest.length === 0) {
        element.removeAttribute("aria-describedby");
        return;
    }
    element.setAttribute("aria-describedby", rest.join(" "));
}

// A field that takes text is focus-visible every time it is clicked into: its tip is for the pointer, not for the keys
// typed in it.
const TextEntry =
    'input:not([type="checkbox"]):not([type="radio"]):not([type="button"]):not([type="submit"]):not([type="range"]), textarea, select, [contenteditable]:not([contenteditable="false"])';

export function focusVisible(element: Element): boolean {
    try {
        return !element.matches(TextEntry) && element.matches(":focus-visible");
    } catch {
        return true;
    }
}
