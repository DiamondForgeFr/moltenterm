// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// Keeping the steps in view where they are when a list of steps grows or shrinks above them (#3184): the developer shows
// every step, goes back to the last ones, or the agent begins a step while they read. Where each step stands is read from the
// page just before it changes, and the first one still there afterwards is what the list holds in place
// (conversation-view.tsx), before the change is painted.

import { Component, createContext, createRef, ReactNode } from "react";

// Something on screen and how far its top is under the top of the list's box.
export type Spot = { el: Element; top: number };

export type ListHold = {
    // The list's box on screen, null while the list follows its end: what arrives scrolls into view then.
    box: () => { top: number; bottom: number } | null;
    hold: (spot: Spot) => void;
    // The work changed while the list follows its end: it goes there at once.
    follow: (work: Element) => void;
};

export const ListHoldContext = createContext<ListHold>(null);

const StepRows = ".mt-conv-step:not(.mt-conv-before)";
export const BeforeRow = ".mt-conv-before";
const CountRow = ".mt-conv-work-head";

// What of the work is in view, by what must stay still first: the steps, then the line that counts the ones before them, then
// the count of the list.
export function spotsIn(work: Element, box: { top: number; bottom: number }): Spot[] {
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
