// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// How a block of the companion answers the message field that asked for it (companion-block-request.ts; #3041 for the Context
// block, #3211 for the Agents block): in view, lit for a moment (companion-reveal.css), and the keyboard on it.

import { useAtomValue } from "jotai";
import { useEffect, useRef, useState } from "react";
import { answerBlockRequest, AskedBlock, blockRequestAtom } from "./companion-block-request";
import { FlowPlacedEvent } from "./companion-flow-model";
import "./companion-reveal.css";

// How long the block stays lit once it was brought into view.
const LitMs = 1400;

export type RevealOptions = {
    // Called as the block answers, before it is scrolled to.
    onReveal?: () => void;
    // What of the block must be seen, the least important first: the last one found has the last word.
    within?: string[];
};

function bringIntoView(block: HTMLElement, within: string[]) {
    block?.scrollIntoView({ block: "nearest" });
    for (const selector of within ?? []) {
        block?.querySelector(selector)?.scrollIntoView({ block: "nearest" });
    }
}

// ready: the block is drawn with what it has to show. The value is whether the block is lit.
export function useReveal(
    section: AskedBlock,
    target: string,
    ref: React.RefObject<HTMLElement>,
    ready: boolean,
    options?: RevealOptions
): boolean {
    const request = useAtomValue(blockRequestAtom);
    const [lit, setLit] = useState(false);
    const opts = useRef(options);
    opts.current = options;
    useEffect(() => {
        if (request == null || request.section !== section || request.blockid !== target || !ready) {
            return;
        }
        // The flow places the blocks after the render, so the block is where it stands at the next frame.
        const frame = requestAnimationFrame(() => {
            answerBlockRequest(request);
            opts.current?.onReveal?.();
            bringIntoView(ref.current, opts.current?.within);
            ref.current?.focus({ preventScroll: true });
            setLit(true);
        });
        return () => cancelAnimationFrame(frame);
    }, [request, section, target, ready]);
    // While it is lit, the block stays in view: a companion that just opened still places its blocks as the ones above fill.
    useEffect(() => {
        if (!lit) {
            return;
        }
        const block = ref.current;
        const again = () => bringIntoView(block, opts.current?.within);
        const flow = block?.parentElement;
        again();
        flow?.addEventListener(FlowPlacedEvent, again);
        const timer = setTimeout(() => setLit(false), LitMs);
        return () => {
            flow?.removeEventListener(FlowPlacedEvent, again);
            clearTimeout(timer);
        };
    }, [lit]);
    return lit;
}
