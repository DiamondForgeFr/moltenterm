// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The toast stack (FR-SHELL-055, DS-SHELL-097): what arrives shows under the notification bell instead of opening the
// whole notification center (#1403). At most three toasts show, the newest nearest the bell; an older one leaves for
// the center, where its notification stays unread. Each kind has its own tone: done green, waiting amber, error red,
// information neutral. Kept apart from the components so the rules can be tested without the app.

import { t } from "./i18n/i18n";
import { displayActions, MoltentermNotification, MoltentermNotificationKind } from "./notifications-model";

export const MaxToasts = 3;
export const MaxToastActions = 2;
// A question's answers all show, so none of them hides in the center (the handoff approval's Allow once, Always for
// this pair and Block, #595).
export const MaxToastAnswers = 3;
// Information leaves by itself after this, unless pointed at or focused; what waits for a gesture stays.
export const ToastDismissMs = 6000;
export const ToastWidthPx = 360;
// A narrow window still gets a readable toast; below this it may cover the window's right margin.
export const ToastMinWidthPx = 240;
export const ToastMinRightPx = 8;
// Between the bell's bottom and the first toast: the bell's row ends there (40 px at zoom 1, WindowRowPx).
export const ToastBellGapPx = 6;
export const ToastFallbackTopPx = 40;

export type ToastTone = "done" | "waiting" | "error" | "info";

export type ToastToneView = { tone: ToastTone; label: string; colorClass: string; icon: string };

// The tone is never told by colour alone: each has its own icon, and screen readers hear its label (a dictionary key
// here, translated by toneOf).
export const ToastTones: Record<MoltentermNotificationKind, ToastToneView> = {
    success: { tone: "done", label: "notif.tone.done", colorClass: "text-success", icon: "circle-check" },
    warning: { tone: "waiting", label: "notif.tone.waiting", colorClass: "text-warning", icon: "triangle-exclamation" },
    error: { tone: "error", label: "notif.tone.error", colorClass: "text-error", icon: "circle-exclamation" },
    info: { tone: "info", label: "notif.tone.info", colorClass: "text-secondary", icon: "circle-info" },
};

export function toneOf(kind: MoltentermNotificationKind): ToastToneView {
    const view = ToastTones[kind] ?? ToastTones.info;
    return { ...view, label: t(view.label) };
}

export type ToastDismissReason = "user" | "timeout" | "collapsed" | "gone";

export type ToastText = { title: string; message?: string; actionLabels?: Record<string, string> };

export type ToastAction = { id: string; label: string; run: () => void | Promise<void> };

// What a caller pushes: a notification's toast, or a question of its own that needs no record in the center (#413's
// "Use the repository's logo?"). Pushing the same id again replaces that toast and makes it the newest.
export type ToastInput = {
    id?: string;
    kind?: MoltentermNotificationKind;
    title: string;
    message?: string;
    // Resolves the texts when the toast renders, so a toast that waits for an answer follows a language switch
    // (FR-I18N-001); title, message and the action labels are then only the first values.
    text?: () => ToastText;
    // An image URL shown at 32 px in place of the tone's icon (the project icon offer, DS-SHELL-101).
    thumbnail?: string;
    // Brokk says it: his face in place of the tone's icon (#2149).
    boss?: boolean;
    actions?: ToastAction[];
    // Stays until dismissed; by default only waiting and error toasts do.
    stays?: boolean;
    // How long a toast that does not stay shows, when not ToastDismissMs (an undo offer's time left, FR-SHELL-095).
    dismissMs?: number;
    // A click on the toast itself, besides its buttons.
    onOpen?: () => void | Promise<void>;
    onDismiss?: (reason: ToastDismissReason) => void;
    // The notification this toast shows, if any.
    notificationId?: string;
    // The actions are the answers to one question: up to MaxToastAnswers show.
    question?: boolean;
};

export type Toast = ToastInput & {
    id: string;
    revision?: number;
    kind: MoltentermNotificationKind;
    actions: ToastAction[];
    stays: boolean;
};

export function checkStays(kind: MoltentermNotificationKind): boolean {
    return kind === "warning" || kind === "error";
}

export function makeToast(input: ToastInput, id: string): Toast {
    const kind = input.kind ?? "info";
    return {
        ...input,
        id: input.id ?? id,
        kind,
        actions: (input.actions ?? []).slice(0, input.question ? MaxToastAnswers : MaxToastActions),
        stays: input.stays ?? checkStays(kind),
    };
}

export type ToastStackPlace = { top: number; left: number; width: number };

export type ToastStackFrame = {
    windowWidth: number;
    // The frame margin (--mt-frame-gap): between the window's edges and the panels.
    frameGap: number;
    // The bell's bottom edge, null when there is no bell to come from.
    bellBottom?: number;
    bellRight?: number;
    // The sidebar's right edge as drawn: at or below 0 while it waits off the window's left edge (hidden). Null when the
    // bell is not in the sidebar (the tab bar's, without the Spaces frame): the stack then hangs under the bell.
    sidebarRight?: number;
};

// Where the stack sits (#1403): it comes from the bell, so its top is the bell's row's bottom and its left the room
// right of the sidebar, docked or floating. The top field lives in the sidebar: a stack beside it never covers it.
// Hidden, the sidebar leaves the frame margin. The window row's height stands in when there is no bell (a preview).
export function toastStackPlace(frame: ToastStackFrame): ToastStackPlace {
    const gap = Math.max(0, frame.frameGap);
    const top =
        frame.bellBottom != null && frame.bellBottom > 0 ? frame.bellBottom + ToastBellGapPx : ToastFallbackTopPx;
    const right = Math.max(gap, ToastMinRightPx);
    if (frame.sidebarRight == null && frame.bellRight != null && frame.bellRight > 0) {
        const width = Math.max(ToastMinWidthPx, Math.min(ToastWidthPx, frame.windowWidth - gap - right));
        const left = Math.max(gap, Math.min(frame.bellRight - width, frame.windowWidth - width - right));
        return { top, left, width };
    }
    const left = frame.sidebarRight != null && frame.sidebarRight > 0 ? frame.sidebarRight + gap : gap;
    return { top, left, width: Math.max(ToastMinWidthPx, Math.min(ToastWidthPx, frame.windowWidth - left - right)) };
}

export type ToastFlight = { x: number; y: number };

// Where a notification's toast that times out flies (#1403), as a shift of its top-left corner: under Brokk's face, which
// stands where the bell was, never onto it (#2213). The toast shrinks from that corner and spreads right and down of it,
// so a corner that never rises above the face's bottom edge keeps the whole flight clear of his face.
export function toastFlightTarget(
    face: { left: number; width: number; bottom: number },
    own: { left: number; top: number }
): ToastFlight {
    return { x: face.left + face.width / 2 - own.left, y: face.bottom + ToastBellGapPx - own.top };
}

export type PlaceRect = { left: number; top: number; right: number; bottom: number };

// A stack whose height is not measured yet stands for one toast.
export const ToastStackMinHeightPx = 64;

function overlaps(a: PlaceRect, b: PlaceRect): boolean {
    return a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom;
}

// The stack kept clear of what Brokk stands on (#2241): his face, his open group (the square, the rail, the block, the
// field and the panel) and his visit. Starting from where the stack comes from, it moves right of what it would cover
// while the window has room for a toast there, and below it otherwise, so a toast for a gesture made in his panel shows
// beside that panel. `height` is the stack's own, measured.
export function toastStackClear(
    place: ToastStackPlace,
    height: number,
    avoid: PlaceRect[],
    frame: Pick<ToastStackFrame, "windowWidth" | "frameGap">
): ToastStackPlace {
    const gap = Math.max(ToastBellGapPx, frame.frameGap);
    const rightMargin = Math.max(frame.frameGap, ToastMinRightPx);
    const tall = Math.max(height, ToastStackMinHeightPx);
    const rects = (avoid ?? []).filter((r) => r != null && r.right > r.left && r.bottom > r.top);
    let p = place;
    for (let step = 0; step <= rects.length; step++) {
        const box = { left: p.left, top: p.top, right: p.left + p.width, bottom: p.top + tall };
        const hit = rects.filter((r) => overlaps(box, r));
        if (hit.length === 0) {
            return p;
        }
        const left = Math.max(...hit.map((r) => r.right)) + gap;
        const room = frame.windowWidth - left - rightMargin;
        p =
            room >= ToastMinWidthPx
                ? { top: p.top, left, width: Math.min(ToastWidthPx, room) }
                : { ...p, top: Math.max(...hit.map((r) => r.bottom)) + gap };
    }
    // Still in the way after every move: below all of them.
    return { ...p, top: Math.max(p.top, ...rects.map((r) => r.bottom + gap)) };
}

// The stack shows the newest toast first, nearest the bell.
export function bellOrder(stack: Toast[]): Toast[] {
    return [...stack].reverse();
}

export type StackPush = { stack: Toast[]; collapsed: Toast[] };

// Newest last; beyond MaxToasts the oldest leave the stack.
export function pushToast(stack: Toast[], toast: Toast): StackPush {
    const next = [...stack.filter((t) => t.id !== toast.id), toast];
    const over = Math.max(0, next.length - MaxToasts);
    return { stack: next.slice(over), collapsed: next.slice(0, over) };
}

export function removeToast(stack: Toast[], id: string): Toast[] {
    return stack.filter((t) => t.id !== id);
}

export function notificationToastId(notificationId: string): string {
    return `notif:${notificationId}`;
}

// A notification asks a question when each of its buttons gives an answer to the same gesture (the keep-awake policy,
// the handoff approval).
export function checkQuestion(entry: MoltentermNotification): boolean {
    const actions = displayActions(entry);
    return (
        actions.length > MaxToastActions &&
        actions.every((a) => a.kind === "gesture" && a.gesture != null && a.gesture === actions[0].gesture)
    );
}

// A notification's buttons in a toast: Go to the terminal first for a waiting agent, two at most, except a question's
// answers.
export function toastActionsOf(entry: MoltentermNotification) {
    return displayActions(entry).slice(0, checkQuestion(entry) ? MaxToastAnswers : MaxToastActions);
}

// A toast of a notification goes once the notification no longer asks to be read: read here or in another window,
// resolved, archived or deleted.
export function goneNotificationToasts(stack: Toast[], entries: MoltentermNotification[]): string[] {
    const unread = new Set(entries.filter((e) => !e.read && e.resolved == null && e.archived == null).map((e) => e.id));
    return stack.filter((t) => t.notificationId != null && !unread.has(t.notificationId)).map((t) => t.id);
}
