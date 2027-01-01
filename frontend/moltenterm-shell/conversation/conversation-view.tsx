// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The conversation of an agent's session (FR-CONV-002, #3069): what the developer said, what the agent did as steps and
// what it answered, from the session's transcript, read-only. A reason stands where no conversation can be shown, and the
// view is never an empty list. The list is virtualised by turn, follows what arrives while the developer is at its end, and
// leaves them where they are once they scrolled up; the state of the agent stays in view under it. Nothing here sends,
// answers or types into the terminal.

import { cn } from "@/util/util";
import { useVirtualizer } from "@tanstack/react-virtual";
import { lazy, Suspense, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { AgentStateInfo } from "../agent-state-model";
import type { ImageLoader } from "../companion/companion-tips";
import { EmptyState } from "../empty-state";
import { useT } from "../i18n/i18n";
import { serverText } from "../i18n/server-text";
import { makeShownTexts } from "./conversation-arrivals";
import { ConversationEnv, ConversationEnvContext } from "./conversation-env";
import { listFoldOf, makeFoldStore } from "./conversation-folds";
import { followsAfterScroll, heldScrollTop, Pin, RoundingPx } from "./conversation-hold";
import { ConversationImages } from "./conversation-images";
import {
    anchorAt,
    firstEndingAfter,
    Folds,
    placeRows,
    ScrollAnchor,
    ScrollMemory,
    scrollTopOf,
    sizesOf,
} from "./conversation-kept";
import { agentWorks, lineShown, LiveStrip, questionWaiting, turnSaysWorking, turnWaits } from "./conversation-live";
import {
    ConversationRow,
    conversationRows,
    ConversationState,
    ConvTurn,
    EarlierHeld,
    isNearEnd,
    NoEarlier,
} from "./conversation-model";
import { StartingPoints } from "./conversation-starts";
import { stepName } from "./conversation-step";
import { plannedTurn, Step } from "./conversation-steps";
import { BeforeRow, ListHold, ListHoldContext, Spot } from "./conversation-steps-hold";
import { EarlierLine, EndedLine, TurnView } from "./conversation-turn";
import "./conversation.css";
import { RequestsProvider } from "./request-context";
import type { RequestReader } from "./request-model";

const ConversationChanges = lazy(() =>
    import("./conversation-changes").then((m) => ({ default: m.ConversationChanges }))
);

const EstimatedTurnPx = 160;
const EstimatedLinePx = 40;
const OverscanRows = 4;
// The list reads the page before its first turn once the developer is this close to its top.
const TopLoadPx = 24;
// The lines that say the agent works, with the loader and a time (conversation-step.tsx).
const StepInProgress = '.mt-conv-step[data-status="doing"]:not([data-waiting]) > .mt-conv-step-line';

type OnLink = (url: string) => void;

export type ListMemory = {
    // Where the list starts: the place the developer was at when it was last drawn.
    memory?: ScrollMemory;
    // Called as the developer scrolls, with the place they are at.
    onAnchor?: (anchor: ScrollAnchor) => void;
    // Called once the list goes away, with the height of every row it drew.
    onSizes?: (sizes: Record<string, number>) => void;
    // Called as the developer folds or unfolds something.
    onFolds?: (folds: Folds) => void;
};

function estimateOf(row: ConversationRow): number {
    return row.kind === "turn" ? EstimatedTurnPx : EstimatedLinePx;
}

function isAtEnd(el: HTMLElement): boolean {
    return el.scrollHeight - el.scrollTop - el.clientHeight <= 1;
}

// The turn at the top of the view and how far its start is above the view's top: what stays still when turns are added
// before it. Null when no turn is in reach.
function turnAnchor(rows: ConversationRow[], measured: { start: number; end: number }[], scrollTop: number): Pin {
    for (let i = Math.max(0, firstEndingAfter(measured, scrollTop)); i < rows.length && i < measured.length; i++) {
        if (rows[i].kind === "turn") {
            return { key: rows[i].key, offset: Math.round(scrollTop - measured[i].start) };
        }
    }
    return null;
}

function ConversationList({
    rows,
    works,
    waits,
    memory,
    onAnchor,
    onSizes,
    onLoadEarlier,
    onFollowing,
    onStepShown,
    toEnd,
}: {
    rows: ConversationRow[];
    // The agent works: the last turn is still being written. Without it, a turn the transcript did not close is over.
    works: boolean;
    // The agent waits for the developer (turnWaits): the turn does not say it works (point 13 of the review of #3102).
    waits?: boolean;
    onLoadEarlier?: () => void;
    // Called when the developer leaves the end of the list or comes back to it.
    onFollowing?: (following: boolean) => void;
    // Called at the end of the list with whether the line of the step in progress is in view.
    onStepShown?: (shown: boolean) => void;
    // Filled with what scrolls to the end.
    toEnd?: { current: () => void };
} & Omit<ListMemory, "onFolds">) {
    const t = useT();
    // A session that ended has a line of its own after its last turn.
    const lastRow = rows[rows.length - 1];
    const lastTurnKey = (lastRow.kind === "turn" ? lastRow : rows[rows.length - 2])?.key;
    const scrollRef = useRef<HTMLDivElement>(null);
    // True while the developer is at the end of the list: what arrives then scrolls into view. Once they scroll up it
    // stays false, and nothing moves under them, until they come back to the end.
    const following = useRef(memory?.anchor?.following ?? true);
    const sizes = useRef(memory?.sizes ?? {});
    // The height of the view when the list was last put at its end.
    const endHeight = useRef(0);
    const rowsRef = useRef(rows);
    rowsRef.current = rows;
    const reading = useRef<Pin>(null);
    const pinned = useRef<Pin>(null);
    // A list shorter than the view stands on what is under it: .mt-conv-lead takes the free space above it. While the reader
    // does not follow the end, that space keeps the height it had: what they unfold, and what arrives, then grows downwards.
    const leadRef = useRef<HTMLDivElement>(null);
    const lead = useRef(0);
    // Computed once: the list opens where it was left, so that its first frame is the right one.
    const startAt = useRef<number>(undefined);
    if (startAt.current === undefined) {
        const placed = placeRows(
            rows.map((row) => row.key),
            sizes.current,
            EstimatedTurnPx
        );
        startAt.current = scrollTopOf(memory?.anchor, placed);
        if (startAt.current != null) {
            following.current = false;
        }
    }
    const virtualizer = useVirtualizer({
        count: rows.length,
        getScrollElement: () => scrollRef.current,
        estimateSize: (index) => sizes.current[rows[index].key] ?? estimateOf(rows[index]),
        overscan: OverscanRows,
        getItemKey: (index) => rows[index].key,
        initialOffset: startAt.current ?? 0,
        scrollMargin: lead.current,
    });
    const total = virtualizer.getTotalSize();
    // The step that stays where it is while its list grows or shrinks above it (conversation-steps-hold.tsx), until the
    // developer scrolls: the row is measured after it is drawn, and each measure can move it again.
    const held = useRef<Spot>(null);
    // Where the list last scrolled itself for it: that scroll says nothing of where the developer went.
    const heldAt = useRef<number>(null);
    // The developer has just folded something: back at the end of the list, they follow it again.
    const folding = useRef(false);
    const letGo = () => {
        held.current = null;
        heldAt.current = null;
        folding.current = false;
    };
    const holdStep = () => {
        const el = scrollRef.current;
        const spot = held.current;
        if (el == null || spot == null) {
            return;
        }
        if (!spot.el.isConnected) {
            letGo();
            return;
        }
        const top = () => spot.el.getBoundingClientRect().top - el.getBoundingClientRect().top;
        const moved = top() - spot.top;
        if (Math.abs(moved) < RoundingPx) {
            return;
        }
        el.scrollTop += moved;
        heldAt.current = el.scrollTop;
        // Short of room to scroll, it stays where it could be put: what arrives later must not bring it back.
        spot.top = top();
    };
    const rowOf = (el: Element) => el?.closest<HTMLElement>("[data-index]");
    // A row is measured only after it is drawn: until then the list has the height of the row as it was, and no room to scroll
    // as far as the step went. The height is the one the next draw gives it. Says how much the row grew.
    const makeRoom = (row: HTMLElement): number => {
        const measured = row == null ? null : virtualizer.measurementsCache[Number(row.dataset.index)];
        if (measured == null) {
            return 0;
        }
        const grew = row.offsetHeight - measured.size;
        row.parentElement.style.height = `${virtualizer.getTotalSize() + grew}px`;
        return grew;
    };
    // The virtualizer moves the list by what a row grew when its top is out of view. It would count it twice for the row that
    // holds the step, put back from the step itself, and for a list that follows its end, which goes there by itself.
    virtualizer.shouldAdjustScrollPositionOnItemSizeChange = (row, _delta, instance) => {
        const holder = rowOf(held.current?.el);
        if (following.current || (holder != null && Number(holder.dataset.index) === row.index)) {
            return false;
        }
        return row.start < (instance.scrollOffset ?? 0) + instance["scrollAdjustments"];
    };
    const listHold = useMemo<ListHold>(
        () => ({
            box: () => (following.current ? null : (scrollRef.current?.getBoundingClientRect() ?? null)),
            hold: (spot) => {
                pinned.current = null;
                held.current = spot;
                makeRoom(rowOf(spot.el));
                holdStep();
            },
            follow: (work) => {
                const el = scrollRef.current;
                const row = rowOf(work);
                if (el != null && row != null && Math.abs(makeRoom(row)) >= RoundingPx) {
                    el.scrollTop = el.scrollHeight;
                }
            },
        }),
        []
    );
    const holdLead = (followed: boolean) => {
        const el = scrollRef.current;
        const space = leadRef.current;
        if (el == null || space == null) {
            return;
        }
        const was = space.offsetHeight;
        const scrolled = el.scrollTop;
        lead.current = followed ? 0 : was;
        space.style.flexBasis = `${lead.current}px`;
        const gone = was - space.offsetHeight;
        if (gone > 0) {
            el.scrollTop = scrolled - gone;
        }
    };
    const setFollowing = (next: boolean) => {
        if (following.current === next) {
            return;
        }
        following.current = next;
        holdLead(next);
        if (next) {
            pinned.current = null;
            letGo();
        }
        onFollowing?.(next);
    };
    const measureStep = () => {
        const el = scrollRef.current;
        if (el != null && following.current) {
            const lines = Array.from(el.querySelectorAll(StepInProgress), (line) => line.getBoundingClientRect());
            onStepShown?.(lineShown(lines, el.getBoundingClientRect()));
        }
    };
    useLayoutEffect(() => {
        const el = scrollRef.current;
        if (el != null && startAt.current != null) {
            el.scrollTop = startAt.current;
        }
        // The focus a switch gave the conversation waited for the list: it goes to it now, for the keys that scroll.
        const holder = el?.closest<HTMLElement>("[data-conv-focus]");
        if (el != null && holder != null && document.activeElement === holder) {
            (holder.querySelector<HTMLElement>("[data-conv-input]") ?? el).focus({ preventScroll: true });
        }
        onFollowing?.(following.current);
        if (toEnd != null) {
            toEnd.current = () => {
                const list = scrollRef.current;
                if (list == null) {
                    return;
                }
                setFollowing(true);
                list.scrollTop = list.scrollHeight;
            };
        }
    }, []);
    useLayoutEffect(() => {
        const el = scrollRef.current;
        if (el != null && following.current) {
            el.scrollTop = el.scrollHeight;
        }
    }, [total, rows.length]);
    // The list shrinks when what sits under it grows (the message field takes lines, a message on its way): a reader at the end
    // stays at the end, and a reader who scrolled up keeps the place they were reading.
    useLayoutEffect(() => {
        const el = scrollRef.current;
        if (el == null || typeof ResizeObserver === "undefined") {
            return;
        }
        const watch = new ResizeObserver(() => {
            endHeight.current = el.clientHeight;
            if (following.current) {
                el.scrollTop = el.scrollHeight;
                measureStep();
            }
        });
        watch.observe(el);
        return () => watch.disconnect();
    }, []);
    // Turns added before the first one the developer sees (earlier messages read, or turns that joined them): what they
    // were reading stays where it is, and the new turns are above it. The new rows are drawn with an estimated height and
    // measured once they are on screen, each measure moving what is below them: the turn is pinned, and put back where it was
    // from its real place after every draw, until the developer scrolls.
    const firstTurn = rows.find((row) => row.kind === "turn")?.key;
    const wasFirst = useRef(firstTurn);
    useLayoutEffect(() => {
        const was = wasFirst.current;
        wasFirst.current = firstTurn;
        if (was == null || was === firstTurn || reading.current == null || following.current) {
            return;
        }
        letGo();
        pinned.current = reading.current;
    }, [firstTurn]);
    useLayoutEffect(() => {
        const el = scrollRef.current;
        holdStep();
        if (el == null || !folding.current || held.current == null) {
            return;
        }
        // A short list folded back overflows by what the control that goes back to the end took from its height, and no more: the
        // space kept above it makes up for that.
        const left = el.scrollHeight - el.scrollTop - el.clientHeight;
        if (isAtEnd(el) || (left <= lead.current && isNearEnd(el.scrollHeight, el.scrollTop, el.clientHeight))) {
            setFollowing(true);
        }
    });
    useLayoutEffect(() => {
        const el = scrollRef.current;
        const pin = pinned.current;
        if (el == null || pin == null) {
            return;
        }
        const index = rowsRef.current.findIndex((row) => row.key === pin.key);
        if (index < 0) {
            pinned.current = null;
            return;
        }
        const node = el.querySelector<HTMLElement>(`[data-index="${index}"]`);
        const column = node?.parentElement;
        const start =
            node != null && column != null
                ? node.getBoundingClientRect().top - column.getBoundingClientRect().top + lead.current
                : virtualizer.measurementsCache[index]?.start;
        if (start == null) {
            return;
        }
        const held = heldScrollTop(pin, start, el.scrollTop);
        if (held != null) {
            el.scrollTop = held;
        }
    });
    // After the list is put at its end, and before the frame is painted: the strip under it comes or goes with what is drawn.
    useLayoutEffect(measureStep);
    useLayoutEffect(() => {
        const el = scrollRef.current;
        if (el == null) {
            return;
        }
        const release = () => {
            pinned.current = null;
            letGo();
        };
        const byTheDeveloper = ["wheel", "touchstart", "pointerdown", "keydown"] as const;
        byTheDeveloper.forEach((name) => el.addEventListener(name, release, { passive: true }));
        return () => byTheDeveloper.forEach((name) => el.removeEventListener(name, release));
    }, []);
    useEffect(
        () => () => {
            const drawn = virtualizer.measurementsCache.flatMap((m) => {
                const row = rowsRef.current[m.index];
                return row == null ? [] : [{ key: row.key, start: m.start, end: m.end }];
            });
            onSizes?.(sizesOf(drawn));
        },
        []
    );
    const onScroll = () => {
        const el = scrollRef.current;
        if (el == null) {
            return;
        }
        if (heldAt.current == null || Math.abs(el.scrollTop - heldAt.current) > RoundingPx) {
            const nearEnd = isNearEnd(el.scrollHeight, el.scrollTop, el.clientHeight);
            setFollowing(followsAfterScroll(following.current, el.clientHeight, endHeight.current, nearEnd));
        }
        measureStep();
        const measured = virtualizer.measurementsCache;
        reading.current = turnAnchor(rowsRef.current, measured, el.scrollTop);
        const first = rowsRef.current[0];
        if (first?.kind === "earlier" && first.earlier === "more" && el.scrollTop <= TopLoadPx) {
            onLoadEarlier?.();
        }
        if (onAnchor == null) {
            return;
        }
        const top = measured[firstEndingAfter(measured, el.scrollTop)];
        const row = top == null ? null : rowsRef.current[top.index];
        onAnchor(
            anchorAt(
                row == null ? [] : [{ key: row.key, start: top.start, end: top.end }],
                el.scrollTop,
                following.current
            )
        );
    };
    // Unfolding is reading: what the developer opens stays where it is, and what arrives does not scroll it away.
    // Not in the capture phase: React would draw the control that goes back to the end before the click reaches the fold, and
    // the list, a few pixels taller, would already have moved.
    const onClick = (e: React.MouseEvent) => {
        const el = scrollRef.current;
        const control = (e.target as HTMLElement).closest?.("[aria-expanded]");
        if (el == null || control == null) {
            return;
        }
        // At the very end, the end holds the last steps where they are while the ones above them come or go.
        if (following.current && isAtEnd(el) && control.closest(BeforeRow) != null) {
            return;
        }
        setFollowing(false);
        folding.current = control.getAttribute("aria-expanded") === "true";
        held.current = { el: control, top: control.getBoundingClientRect().top - el.getBoundingClientRect().top };
    };
    return (
        <div
            ref={scrollRef}
            className="mt-conv-scroll"
            role="log"
            tabIndex={0}
            aria-label={t("conversation.list")}
            aria-live="off"
            onScroll={onScroll}
            onClick={onClick}
            data-testid="conversation-list"
        >
            <ListHoldContext.Provider value={listHold}>
                <div ref={leadRef} className="mt-conv-lead" />
                <div className="mt-conv-col" style={{ height: total }}>
                    {virtualizer.getVirtualItems().map((virtual) => {
                        const row = rows[virtual.index];
                        return (
                            <div
                                key={virtual.key}
                                ref={virtualizer.measureElement}
                                data-index={virtual.index}
                                data-kind={row.kind}
                                className="mt-conv-row"
                                style={{
                                    position: "absolute",
                                    top: 0,
                                    left: 0,
                                    width: "100%",
                                    transform: `translateY(${virtual.start - virtualizer.options.scrollMargin}px)`,
                                }}
                            >
                                {row.kind === "turn" ? (
                                    <TurnView
                                        turn={row.turn}
                                        open={row.open === true && works}
                                        waits={row.open === true && waits === true}
                                        last={row.key === lastTurnKey}
                                    />
                                ) : row.kind === "earlier" ? (
                                    <EarlierLine mode={row.earlier} onMore={onLoadEarlier} />
                                ) : (
                                    <EndedLine />
                                )}
                            </div>
                        );
                    })}
                </div>
            </ListHoldContext.Provider>
        </div>
    );
}

// The step the agent is on, named on the control that goes back to the end: its plan's when it keeps one, which comes last.
function currentStep(last: ConvTurn, ended: boolean, works: boolean): Step {
    if (last == null || last.ended || ended || !works) {
        return null;
    }
    const { blocks } = plannedTurn(last, true);
    for (let i = blocks.length - 1; i >= 0; i--) {
        const block = blocks[i];
        const step = block.kind === "work" ? block.steps.find((s) => s.status === "doing") : null;
        if (step != null) {
            return step;
        }
    }
    return null;
}

export function ConversationView({
    state,
    earlier = NoEarlier,
    agent,
    blockId,
    loadImage,
    onLink,
    onShowTerminal,
    onLoadEarlier,
    requestReader,
    brokk,
    onStart,
    toEndSignal = 0,
    asking = false,
    className,
    memory,
    onAnchor,
    onSizes,
    onFolds,
}: {
    state: ConversationState;
    // The turns read before the ones wavesrv keeps (conversation-earlier.ts).
    earlier?: EarlierHeld;
    // The state of the agent the session belongs to: what the strip under the list says, and whether the last turn goes on.
    agent?: AgentStateInfo;
    // The terminal whose session holds the images, and the way they are read (wavesrv's by default).
    blockId?: string;
    loadImage?: ImageLoader;
    // Opens an http or https address of the agent's text. Without it, no link is a click target.
    onLink?: OnLink;
    // Puts the terminal in front. Without it, what the view leaves to the terminal has no control that goes there.
    onShowTerminal?: () => void;
    onLoadEarlier?: () => void;
    // Reads a whole request of the conversation and its pictures (#3166).
    requestReader?: RequestReader;
    // The name of the foreman who tells MoltenTerm's own requests (#2149); none while the developer hides him.
    brokk?: string;
    // The message field exists and takes what a starting point says (conversation-draft.ts): without it, the empty
    // session offers none.
    onStart?: (text: string) => void;
    // Changes when the developer sends a message from the field (conversation-draft.ts): the newest turn comes into view,
    // where the answer will appear, even for one who scrolled up. Loading earlier turns never changes it.
    toEndSignal?: number;
    // A card of the message field's place holds what the agent waits for: the state line leaves it to the card (LiveStrip).
    asking?: boolean;
    className?: string;
} & ListMemory) {
    const t = useT();
    const works = agentWorks(agent);
    const rows = useMemo(() => conversationRows(state, earlier), [state, earlier]);
    const lastTurn: ConvTurn = state.turns[state.turns.length - 1];
    const step = useMemo(() => currentStep(lastTurn, state.ended, works), [lastTurn, state.ended, works]);
    const stepWords = step == null ? null : stepName(step, t);
    const answer = useMemo(() => questionWaiting(lastTurn, state.ended), [lastTurn, state.ended]);
    const [reviewing, setReviewing] = useState<ConvTurn>(null);
    const [following, setFollowing] = useState(true);
    const toEnd = useRef<() => void>(() => {});
    const seenSignal = useRef(toEndSignal);
    useEffect(() => {
        if (toEndSignal === seenSignal.current) {
            return;
        }
        seenSignal.current = toEndSignal;
        toEnd.current();
    }, [toEndSignal]);
    const onFoldsRef = useRef(onFolds);
    onFoldsRef.current = onFolds;
    const folds = useMemo(() => makeFoldStore(memory?.folds ?? {}, (next) => onFoldsRef.current?.(next)), []);
    // Another session in the same terminal is read from its start: what it holds then was written before.
    const shown = useMemo(makeShownTexts, [state.session?.started]);
    useEffect(() => {
        if (state.status === "ready") {
            shown.note(state.turns);
        }
    }, [shown, state]);
    const [stepShown, setStepShown] = useState(true);
    // Read from the store as a yes or no, so that a step that unfolds does not draw the whole view again.
    const saysWorking = () =>
        turnSaysWorking(lastTurn, state.ended, agent, {
            listed: (block) => folds.get(listFoldOf(block.key)) ?? block.listed,
            stepShown,
        });
    const inTurn = useSyncExternalStore(folds.subscribe, saysWorking, saysWorking);
    const env = useMemo<ConversationEnv>(
        () => ({ folds, shown, onLink, onShowTerminal, onReview: setReviewing }),
        [folds, shown, onLink, onShowTerminal]
    );
    let body: React.ReactNode;
    if (state.status === "loading") {
        body = <EmptyState loading icon="message" title={t("conversation.loading")} testId="conversation-loading" />;
    } else if (state.status === "reason") {
        body = (
            <EmptyState
                icon="message"
                title={t("conversation.reasonTitle")}
                hint={serverText(state.messagetext, state.message)}
                testId="conversation-reason"
            />
        );
    } else if (rows.length === 0 && onStart != null) {
        body = <StartingPoints onPick={onStart} />;
    } else if (rows.length === 0) {
        body = (
            <EmptyState
                icon="message"
                title={t("conversation.noMessageTitle")}
                hint={t("conversation.noMessageHint")}
                testId="conversation-empty"
            />
        );
    } else {
        body = (
            <ConversationList
                rows={rows}
                works={works}
                waits={turnWaits(agent, asking)}
                memory={memory}
                onAnchor={onAnchor}
                onSizes={onSizes}
                onLoadEarlier={onLoadEarlier}
                onFollowing={setFollowing}
                onStepShown={setStepShown}
                toEnd={toEnd}
            />
        );
    }
    const showsList = state.status === "ready" && rows.length > 0;
    return (
        <ConversationEnvContext.Provider value={env}>
            <ConversationImages blockId={blockId} loadImage={loadImage}>
                <div className={cn("mt-conv", className)} data-testid="conversation" data-status={state.status}>
                    <RequestsProvider
                        state={state}
                        earlier={earlier}
                        agent={agent}
                        asking={asking}
                        brokk={brokk}
                        reader={requestReader}
                    >
                        {body}
                    </RequestsProvider>
                    {showsList && !state.ended ? (
                        <LiveStrip
                            agent={agent}
                            step={stepWords == null ? "" : `${stepWords.label} ${stepWords.target}`.trim()}
                            inTurn={inTurn}
                            answer={answer}
                            asking={asking}
                            scrolledUp={!following}
                            onEnd={() => toEnd.current()}
                        />
                    ) : null}
                </div>
                {reviewing != null ? (
                    <Suspense fallback={null}>
                        <ConversationChanges turn={reviewing} onClose={() => setReviewing(null)} />
                    </Suspense>
                ) : null}
            </ConversationImages>
        </ConversationEnvContext.Provider>
    );
}
