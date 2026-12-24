// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The id of a row of the field's lists, which the field names as its active descendant while it keeps the keyboard. Apart from
// the lists' own file, which is loaded when the first list opens.

export function optionId(listId: string, index: number): string {
    return `${listId}-${index}`;
}
