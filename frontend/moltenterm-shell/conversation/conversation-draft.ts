// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The seam between what the conversation offers to write (its starting points, FR-CONV-002, #3069, AC-8) and the message
// field that writes it (#3070, step 4). The field holds the seam while it is on screen: a terminal's conversation whose
// field is not there offers no starting point, since choosing one would do nothing. A choice only fills the field, through
// the kept draft (conversation-kept.ts), and sends nothing. It also carries what the field tells the view: a message was
// sent, so the view brings the newest turn into view.

import { useSyncExternalStore } from "react";
import { keep, onForgetKept } from "./conversation-kept";

type Field = { fill: (text: string) => void };

const fields = new Map<string, Field>();
const listeners = new Set<() => void>();

function notify() {
    listeners.forEach((listener) => listener());
}

// The message field of a terminal's conversation calls this while it is mounted; fill is called with the text of a starting
// point, for the field to show and focus. It returns what releases the seam.
export function holdDraftField(blockId: string, fill: (text: string) => void): () => void {
    const field: Field = { fill };
    fields.set(blockId, field);
    notify();
    return () => {
        if (fields.get(blockId) === field) {
            fields.delete(blockId);
            notify();
        }
    };
}

export function hasDraftField(blockId: string): boolean {
    return fields.has(blockId);
}

// Writes the text into the draft the field reads, and tells the field when it is on screen, for it to focus. The kept draft is
// the one store, so a hand-off made while no field is mounted (the conversation is not in front, the terminal is) is in the
// field when it comes back. True when the field was there to take it.
export function fillDraft(blockId: string, text: string): boolean {
    keep(blockId, { draft: text });
    const field = fields.get(blockId);
    if (field == null) {
        return false;
    }
    field.fill(text);
    return true;
}

const sends = new Map<string, number>();

onForgetKept((blockId) => void sends.delete(blockId));

// The field calls this as a message leaves it. The view reads the count and brings the newest turn into view, where the answer
// will appear, whether the developer had scrolled up or not.
export function noteSent(blockId: string) {
    sends.set(blockId, (sends.get(blockId) ?? 0) + 1);
    notify();
}

export function sentCountOf(blockId: string): number {
    return sends.get(blockId) ?? 0;
}

export function useSentCount(blockId: string): number {
    return useSyncExternalStore(
        subscribe,
        () => sentCountOf(blockId),
        () => 0
    );
}

function subscribe(listener: () => void): () => void {
    listeners.add(listener);
    return () => {
        listeners.delete(listener);
    };
}

export function useDraftField(blockId: string): boolean {
    return useSyncExternalStore(
        subscribe,
        () => hasDraftField(blockId),
        () => false
    );
}
