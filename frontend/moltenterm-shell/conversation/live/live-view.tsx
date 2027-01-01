// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The agent's live screen in the message field's place (FR-CONV-011, #3221): a head that says who waits and for what, and
// under it the rows of the terminal itself. Nothing is copied: the terminal's element shows over the conversation, moved to
// the place and cut to it (live-place.ts, look.css), so its keys, its mouse, its selection and its links are the terminal's.
// The developer answers there themselves. The one key this file has pressed is the close control's Escape, from its click.

import { globalStore } from "@/app/store/jotaiStore";
import { useAtomValue } from "jotai";
import { X } from "lucide-react";
import { useCallback, useEffect, useLayoutEffect, useRef, type RefObject } from "react";
import { useT } from "../../i18n/i18n";
import { MoltenButton } from "../../suite/button";
import { StatusDot } from "../../suite/labels";
import { LiveTime } from "../conversation-step";
import { PourGround } from "../look-pour-view";
import { EnterGuard } from "./live-enter";
import type { LiveScreenModel, LiveView } from "./live-model";
import { cutOf, frameWidth, padOf, PadY, placeHeight, scrollFor, slimHead, type Cells } from "./live-place";
import { whenRested } from "./live-rest";
import { liveHoldsFocus, liveShownAtom, type LiveTerm } from "./live-term";
import "./live.css";

const TitleKeys = {
    "": { title: "conversation.live.title", short: "conversation.live.titleShort", line: "conversation.live.line" },
    signin: {
        title: "conversation.live.signinTitle",
        short: "conversation.live.signinShort",
        line: "conversation.live.signinLine",
    },
    trust: {
        title: "conversation.live.trustTitle",
        short: "conversation.live.trustShort",
        line: "conversation.live.line",
    },
};

const CutNames = ["x", "y", "top", "right", "bottom", "left"] as const;

function cellsOf(term: LiveTerm): Cells {
    const screen = term.connectElem.querySelector(".xterm-screen")?.getBoundingClientRect();
    if (screen == null || screen.height === 0 || screen.width === 0) {
        return null;
    }
    // Both are moved by the same transform: what parts them is not.
    const from = term.connectElem.getBoundingClientRect();
    return {
        left: screen.left - from.left,
        top: screen.top - from.top,
        width: screen.width,
        height: screen.height,
        cellWidth: screen.width / term.terminal.cols,
        cellHeight: screen.height / term.terminal.rows,
    };
}

// Puts the terminal in the place, and says how to put it there again.
function useTerminalIn(
    blockId: string,
    term: LiveTerm,
    view: LiveView,
    frame: RefObject<HTMLDivElement>,
    place: RefObject<HTMLDivElement>,
    rows: RefObject<HTMLDivElement>
) {
    const { screen } = view;
    const latest = useRef(screen);
    latest.current = screen;
    // The frame never narrows under the developer's eyes while the same screen stands.
    const widest = useRef(0);
    widest.current = Math.max(widest.current, screen.columns);
    const layout = useRef<() => void>(() => {});
    useLayoutEffect(() => {
        const stage = term.connectElem.parentElement;
        const element = term.connectElem;
        const box = frame.current;
        const column = box.parentElement;
        const draw = () => {
            const cells = cellsOf(term);
            if (cells == null || stage == null) {
                return;
            }
            const { top, bottom, topKnown } = latest.current;
            const padding = parseFloat(getComputedStyle(column).paddingLeft) || 0;
            const inner = column.clientWidth - 2 * padding;
            const width = frameWidth(inner, stage.clientWidth, cells, widest.current);
            box.style.width = `${width}px`;
            box.toggleAttribute("data-slim", slimHead(stage.clientWidth, stage.clientHeight));
            box.style.marginInline = `${(inner - width) / 2}px`;
            rows.current.style.height = `${(bottom - top) * cells.cellHeight + 2 * PadY}px`;
            const room = stage.clientHeight - (box.offsetHeight - place.current.offsetHeight);
            place.current.style.height = `${placeHeight(room, cells, bottom - top, topKnown)}px`;
            const origin = stage.getBoundingClientRect();
            const at = place.current.getBoundingClientRect();
            const inPlace = {
                left: at.left - origin.left,
                top: at.top - origin.top,
                width: place.current.clientWidth,
                height: place.current.clientHeight,
            };
            const cut = cutOf(
                inPlace,
                place.current.scrollTop,
                {
                    left: element.offsetLeft,
                    top: element.offsetTop,
                    width: element.offsetWidth,
                    height: element.offsetHeight,
                },
                cells,
                { first: top, count: bottom - top },
                padOf(inPlace.width, cells, widest.current),
                window.devicePixelRatio || 1
            );
            for (const name of CutNames) {
                element.style.setProperty(`--mt-live-${name}`, `${cut[name]}px`);
            }
        };
        layout.current = draw;
        draw();
        const wheel = (e: WheelEvent) => {
            const el = place.current;
            const before = el.scrollTop;
            el.scrollTop += e.deltaY;
            // An agent that follows the mouse has the wheel once the place has nothing more to show. Any other would scroll the
            // terminal's own past into the place.
            if (el.scrollTop !== before || term.terminal.modes.mouseTrackingMode === "none") {
                e.preventDefault();
                e.stopPropagation();
            }
        };
        element.addEventListener("wheel", wheel, { capture: true, passive: false });
        const { terminal } = term;
        const was = terminal.buffer.active.viewportY;
        const scrolledUp = was < terminal.buffer.active.baseY;
        const toScreen = () => {
            if (terminal.buffer.active.viewportY < terminal.buffer.active.baseY) {
                terminal.scrollToBottom();
            }
        };
        toScreen();
        const scrolls = terminal.onScroll(toScreen);
        const sizes = new ResizeObserver(draw);
        [stage, column, box].forEach((el) => sizes.observe(el));
        globalStore.set(liveShownAtom(blockId), true);
        return () => {
            element.removeEventListener("wheel", wheel, { capture: true });
            scrolls.dispose();
            sizes.disconnect();
            if (scrolledUp) {
                terminal.scrollToLine(was);
            }
            globalStore.set(liveShownAtom(blockId), false);
            CutNames.forEach((name) => element.style.removeProperty(`--mt-live-${name}`));
        };
    }, [blockId, term]);
    const follow = screen.choice >= 0 ? screen.choice - screen.top : screen.bottom - screen.top - 1;
    useLayoutEffect(() => {
        const cells = cellsOf(term);
        if (cells == null) {
            return;
        }
        layout.current();
        const el = place.current;
        el.scrollTop = scrollFor(follow, el.scrollTop, el.clientHeight, cells.cellHeight);
        layout.current();
    }, [term, follow]);
    useLayoutEffect(() => layout.current(), [screen]);
    return layout;
}

export function LiveFrame({
    model,
    blockId,
    name,
    view,
    frameRef,
    leaves,
}: {
    model: LiveScreenModel;
    blockId: string;
    name: string;
    view: LiveView;
    frameRef: RefObject<HTMLDivElement>;
    // The screen leaves: whether it had the keyboard.
    leaves: (hadKeyboard: boolean) => void;
}) {
    const t = useT();
    const term = useAtomValue(model.host.term);
    const place = useRef<HTMLDivElement>(null);
    const rows = useRef<HTMLDivElement>(null);
    const resting = useRef<() => void>(null);
    const enters = useRef<EnterGuard>(null);
    const menu = useRef(false);
    menu.current = view.screen.choice >= 0;
    // Declared before the one that hides the terminal: once hidden, it has no focus to tell of.
    useLayoutEffect(() => {
        const frame = frameRef.current;
        return () => leaves(liveHoldsFocus(blockId) || frame.contains(document.activeElement));
    }, [blockId]);
    const layout = useTerminalIn(blockId, term, view, frameRef, place, rows);
    useEffect(() => () => resting.current?.(), []);
    useLayoutEffect(() => {
        const guard = new EnterGuard(performance.now());
        enters.current = guard;
        const element = term.connectElem;
        // In the capture phase, before the terminal reads the key.
        const key = (e: KeyboardEvent) => {
            if (!guard.passes(e, true, menu.current)) {
                e.preventDefault();
                e.stopPropagation();
            }
        };
        const press = () => guard.take();
        element.addEventListener("keydown", key, true);
        element.addEventListener("pointerdown", press, true);
        return () => {
            element.removeEventListener("keydown", key, true);
            element.removeEventListener("pointerdown", press, true);
        };
    }, [term]);
    useLayoutEffect(
        () =>
            model.keyboard.watch(document, {
                holds: (target) => frameRef.current?.contains(target) || term.connectElem.contains(target),
                take: () => frameRef.current?.focus({ preventScroll: true }),
                after: (run) => void setTimeout(run, 0),
            }),
        [model, term]
    );
    // The page drops the keyboard of what it hid as it draws, and may say nothing of it.
    useEffect(() => {
        const handle = requestAnimationFrame(() => model.keyboard.check());
        return () => cancelAnimationFrame(handle);
    }, [model, view]);
    // The frame has the keyboard for the time the developer's hands leave what they were typing.
    const onFrameFocus = (e: React.FocusEvent<HTMLDivElement>) => {
        if (e.target !== e.currentTarget) {
            return;
        }
        const frame = e.currentTarget;
        resting.current?.();
        resting.current = whenRested(() => {
            if (document.activeElement === frame) {
                term.terminal.focus();
            }
            return document.activeElement !== frame;
        });
    };
    // The frame holds the keyboard for a moment, and takes no key for the screen, but the developer's own Escape.
    const onFrameKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
        if (e.target !== e.currentTarget) {
            return;
        }
        enters.current?.passes(e, false, view.screen.choice >= 0);
        if (e.key === "Escape" && !e.repeat) {
            model.closeFromScreen();
        }
    };
    // The close control goes with the menu, a moment before the frame does: the frame keeps the keyboard it had.
    const closeHeld = useRef(false);
    const closeRef = useCallback(
        (el: HTMLButtonElement) => () => {
            closeHeld.current = el === document.activeElement;
        },
        []
    );
    useLayoutEffect(() => {
        if (!view.closes && closeHeld.current) {
            frameRef.current.focus({ preventScroll: true });
        }
        closeHeld.current = false;
    }, [view.closes]);
    const onPlaceClick = () => term.terminal.focus();
    const onPlaceScroll = () => layout.current();
    // Where a level of the menu stays, the next key is for it.
    const onCloseClick = () => {
        model.closeFromScreen();
        frameRef.current?.focus({ preventScroll: true });
    };
    const keys = TitleKeys[view.screen.subject];
    return (
        <div
            ref={frameRef}
            className="mt-live"
            tabIndex={-1}
            onFocus={onFrameFocus}
            onKeyDown={onFrameKeyDown}
            data-testid="live-screen"
        >
            <div className="mt-live-head" role="status">
                <StatusDot state="waiting" className="mt-live-dot" />
                <div className="mt-live-words">
                    <h2 className="mt-live-title">
                        <span className="mt-live-long">{t(keys.title, { name })}</span>
                        <span className="mt-live-short">{t(keys.short, { name })}</span>
                    </h2>
                    <p>{t(keys.line)}</p>
                </div>
                <span className="mt-live-age" aria-hidden>
                    <LiveTime since={view.since} />
                </span>
                {view.closes ? (
                    <MoltenButton
                        ref={closeRef}
                        type="button"
                        variant="icon"
                        size="sm"
                        aria-label={t("conversation.live.close")}
                        data-tip={t("conversation.live.close")}
                        onClick={onCloseClick}
                        data-testid="live-close"
                    >
                        <X size={14} aria-hidden />
                    </MoltenButton>
                ) : null}
            </div>
            <div className="mt-live-screen" role="group" aria-label={t("conversation.live.screen", { name })}>
                <PourGround blockId={blockId} leaving={false} />
                <div
                    ref={place}
                    className="mt-live-place"
                    tabIndex={-1}
                    onClick={onPlaceClick}
                    onScroll={onPlaceScroll}
                    data-testid="live-place"
                >
                    <div ref={rows} />
                </div>
            </div>
        </div>
    );
}
