// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The seam between what the conversation offers to write (its starting points, FR-CONV-002, #3069, AC-8) and the message
// field that writes it (#3070, step 4). The field holds the seam while it is on screen: a terminal's conversation whose
// field is not there offers no starting point, since choosing one would do nothing. A choice only fills the field, through
// the kept draft (conversation-kept.ts), and sends nothing.

import { useSyncExternalStore } from "react";
import { keep } from "./conversation-kept";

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

// Writes the text into the draft the field reads, and tells the field. False when there is no field to write into.
export function fillDraft(blockId: string, text: string): boolean {
    const field = fields.get(blockId);
    if (field == null) {
        return false;
    }
    keep(blockId, { draft: text });
    field.fill(text);
    return true;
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
