// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The words of an account's identity (FR-ACCT-015, #2906), apart from any component so a model can read them: the keys of
// the palette, the names of the icons an account may take in place of its label, and the one rule that reads a key. The
// colours themselves are --df-acct-1 to --df-acct-8 (tokens.css, suite/labels.css); AccountTag draws them.

// The keys of the account palette: no free colour can be typed. must match pkg/molten/agentaccounts/identity.go
export const AccountColors = ["1", "2", "3", "4", "5", "6", "7", "8"] as const;

export type AccountColor = (typeof AccountColors)[number];

// The icons an account may take in place of its label, in the order the editor lists them. must match
// pkg/molten/agentaccounts/identity.go
export const AccountIconNames = [
    "briefcase",
    "house",
    "user",
    "building",
    "flask",
    "graduation",
    "heart",
    "star",
] as const;

export type AccountIconName = (typeof AccountIconNames)[number];

// A key that is no colour of the palette (a hand-edited file) draws as the first colour, never as a colour of its own.
export function accountColorKey(color: string): AccountColor {
    return (AccountColors as readonly string[]).includes(color ?? "") ? (color as AccountColor) : "1";
}
