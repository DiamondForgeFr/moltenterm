// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// Keeping what the developer reads where it is when a turn grows or folds above it (#3184, #3220): they show every step, go
// back to the last ones, the agent begins a step, or says something and its work folds to a line. Where things stand is read
// from the page just before it changes, and the first one still there afterwards is what the list holds in place
// (conversation-view.tsx), before the change is painted.

import { Component, createContext, createRef, ReactNode } from "react";

// Something on screen and how far its top is under the top of the list's box.
export type Spot = { el: Element; top: number };

type Box = { top: number; bottom: number };

export type ListHold = {
    // The list's box on screen, null while the list follows its end: what arrives scrolls into view then.
    box: () => Box | null;
    hold: (spot: Spot) => void;
    // Something changed while the list follows its end: it goes there at once.
    follow: (changed: Element) => void;
};

export const ListHoldContext = createContext<ListHold>(null);

const StepRows = ".mt-conv-step:not(.mt-conv-before)";
export const BeforeRow = ".mt-conv-before";
const CountRow = ".mt-conv-work-head";

// What of the work is in view, by what must stay still first: the steps, then the line that counts the ones before them, then
// the count of the list.
export function spotsIn(work: Element, box: Box): Spot[] {
    return [StepRows, BeforeRow, CountRow]
        .flatMap((rows) => Array.from(work.querySelectorAll(rows)))
        .flatMap((el) => {
            const at = el.getBoundingClientRect();
            return at.bottom > box.top && at.top < box.bottom ? [{ el, top: at.top - box.top }] : [];
        });
}

// What stays where it was: the first of them the change left on the page. When it left none, the line that counts the steps
// takes the place of the first one that went away.
export function spotToHold(spots: Spot[], work: Element): Spot | null {
    if (spots.length === 0) {
        return null;
    }
    const stays = spots.find((spot) => spot.el.isConnected);
    if (stays != null) {
        return stays;
    }
    const line = work.querySelector(BeforeRow) ?? work.querySelector(CountRow);
    return line == null ? null : { el: line, top: spots[0].top };
}

type Snapshot = { spots: Spot[]; following: boolean; focused: Element };

// A class because React gives the page as it was before a change to getSnapshotBeforeUpdate alone.
export class WorkSection extends Component<{ source: string; children: ReactNode }> {
    static contextType = ListHoldContext;
    declare context: ListHold;
    work = createRef<HTMLElement>();

    getSnapshotBeforeUpdate(): Snapshot {
        const work = this.work.current;
        const box = this.context?.box();
        return {
            spots: work == null || box == null ? [] : spotsIn(work, box),
            following: this.context != null && box == null,
            focused: work?.contains(document.activeElement) ? document.activeElement : null,
        };
    }

    componentDidUpdate(_props: unknown, _state: unknown, { spots, following, focused }: Snapshot) {
        const work = this.work.current;
        const spot = spotToHold(spots, work);
        if (spot != null) {
            this.context.hold(spot);
        } else if (following) {
            this.context.follow(work);
        }
        // A step that goes away with the keyboard on it hands it to the line that counts it.
        if (focused != null && !focused.isConnected) {
            const line = work.querySelector(BeforeRow) ?? work.querySelector(CountRow);
            line?.querySelector("button")?.focus({ preventScroll: true });
        }
    }

    render() {
        return (
            <section
                ref={this.work}
                className="mt-conv-work"
                data-testid="conversation-work"
                data-source={this.props.source}
            >
                {this.props.children}
            </section>
        );
    }
}

// The blocks of a turn in view, top first. They follow one another, so the first is found by halves: a long turn holds
// hundreds of texts, and this runs at every record that comes.
export function blocksIn(turn: Element, box: Box): Element[] {
    const blocks = turn.children;
    let low = 0;
    let high = blocks.length;
    while (low < high) {
        const mid = (low + high) >> 1;
        if (blocks[mid].getBoundingClientRect().bottom > box.top) {
            high = mid;
        } else {
            low = mid + 1;
        }
    }
    const found: Element[] = [];
    for (let i = low; i < blocks.length && blocks[i].getBoundingClientRect().top < box.bottom; i++) {
        found.push(blocks[i]);
    }
    return found;
}

type InView = { block: Element; spots: Spot[] };

// What of each block in view must stay still: a text or a message itself, and of some work its steps.
export function inView(turn: Element, box: Box): InView[] {
    return blocksIn(turn, box).flatMap((block) => {
        const spots =
            block.getAttribute("data-kind") === "work"
                ? spotsIn(block, box)
                : [{ el: block, top: block.getBoundingClientRect().top - box.top }];
        return spots.length > 0 ? [{ block, spots }] : [];
    });
}

// The first thing the developer had in view, or what took its place.
export function firstToHold(seen: InView[]): Spot | null {
    for (const { block, spots } of seen) {
        const spot = block.isConnected ? spotToHold(spots, block) : null;
        if (spot != null) {
            return spot;
        }
    }
    return null;
}

type TurnSnapshot = { seen: InView[]; following: boolean };

// A turn as its records come: what arrives under what the developer reads, or folds over it, does not move it.
export class TurnSection extends Component<{ open: boolean; children: ReactNode }> {
    static contextType = ListHoldContext;
    declare context: ListHold;
    turn = createRef<HTMLDivElement>();

    getSnapshotBeforeUpdate(): TurnSnapshot {
        const turn = this.turn.current;
        const box = this.context?.box();
        return {
            seen: turn == null || box == null ? [] : inView(turn, box),
            following: this.context != null && box == null,
        };
    }

    componentDidUpdate(_props: unknown, _state: unknown, { seen, following }: TurnSnapshot) {
        const spot = firstToHold(seen);
        if (spot != null) {
            this.context.hold(spot);
        } else if (following) {
            this.context.follow(this.turn.current);
        }
    }

    render() {
        return (
            <div
                ref={this.turn}
                className="mt-conv-turn"
                data-testid="conversation-turn"
                data-open={this.props.open ? "" : undefined}
            >
                {this.props.children}
            </div>
        );
    }
}
