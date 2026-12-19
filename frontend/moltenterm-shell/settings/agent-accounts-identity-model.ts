// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The rules of an account's identity as the add form and the editor of Settings apply them (FR-ACCT-015, #2906): the defaults
// (the Go twin is pkg/molten/agentaccounts/identity.go), the label an editor accepts and what the form shows before wavesrv
// has chosen it. Only the surfaces of Settings read this file, which the startup JavaScript must not carry: a surface that
// shows a tag reads the identity wavesrv resolved (AccountInfo.color, label, icon) and never needs a default.

import { AccountColors } from "../suite/account-palette";
import { accountsOf, type AccountInfo, type AccountsList } from "./agent-accounts-model";

// The length of an account's label, in characters. must match MinLabelRunes and MaxLabelRunes in
// pkg/molten/agentaccounts/identity.go
export const MinLabelChars = 1;
export const MaxLabelChars = 3;

// The first colour of the palette no account of the agent has, else the least used one, the first in the palette's order on a
// tie: the twin of DefaultColor in pkg/molten/agentaccounts/identity.go, for the preview of the add form, which shows the
// tag before wavesrv has chosen it.
export function defaultAccountColor(used: string[]): string {
    const counts = new Map<string, number>(AccountColors.map((c) => [c, 0]));
    for (const key of used ?? []) {
        if (counts.has(key)) {
            counts.set(key, counts.get(key) + 1);
        }
    }
    let best: string = AccountColors[0];
    for (const key of AccountColors) {
        if (counts.get(key) < counts.get(best)) {
            best = key;
        }
    }
    return best;
}

// The upper-cased first character of the name, "?" while it has none: the twin of DefaultLabel in identity.go.
export function defaultAccountLabel(name: string): string {
    const first = Array.from((name ?? "").trim())[0];
    return first ? first.toUpperCase() : "?";
}

export function accountLabelLength(label: string): number {
    return Array.from(label ?? "").length;
}

// The label an editor accepts: 1 to 3 characters once trimmed, the twin of CleanLabel in identity.go.
export function validAccountLabel(label: string): boolean {
    const n = accountLabelLength((label ?? "").trim());
    return n >= MinLabelChars && n <= MaxLabelChars;
}

// The colours the accounts of one agent use, each with the names of the accounts that carry it, the account being edited
// left out: the editor dims a swatch another account has, and says which one in its tip.
export function usedAccountColors(list: AccountsList, agentId: string, exceptId?: string): Map<string, string[]> {
    const used = new Map<string, string[]>();
    for (const account of accountsOf(list, agentId)) {
        if (account.id === exceptId) {
            continue;
        }
        used.set(account.color, [...(used.get(account.color) ?? []), account.name]);
    }
    return used;
}

export type AccountIdentity = { color: string; label: string; icon: string };

export function identityOf(account: AccountInfo): AccountIdentity {
    return { color: account.color, label: account.label, icon: account.icon ?? "" };
}

// What the developer changed of an account's identity in the add form; a part that was not changed follows its default (the
// first colour the agent's accounts leave free, the name's initial), so the tag keeps up with the name as it is typed.
export type IdentityDraft = { color?: string; label?: string; icon?: string };

export function resolveDraft(draft: IdentityDraft, name: string, defaultColor: string): AccountIdentity {
    return {
        color: draft.color ?? defaultColor,
        label: draft.label ?? defaultAccountLabel(name),
        icon: draft.icon ?? "",
    };
}

// The draft once the developer has set `next` over what the form showed (`resolved`): only the parts that differ are kept.
export function applyIdentity(draft: IdentityDraft, resolved: AccountIdentity, next: AccountIdentity): IdentityDraft {
    const rtn = { ...draft };
    if (next.color !== resolved.color) {
        rtn.color = next.color;
    }
    if (next.label !== resolved.label) {
        rtn.label = next.label;
    }
    if (next.icon !== resolved.icon) {
        rtn.icon = next.icon;
    }
    return rtn;
}

export type AddFormIdentities = {
    identity: AccountIdentity;
    currentIdentity: AccountIdentity;
    // The colours the others have, with their names, for the swatches' tips and the note under them.
    used: Map<string, string[]>;
    currentUsed: Map<string, string[]>;
};

// The identities the add form shows before wavesrv has chosen them, in the order wavesrv chooses them (ResolveIdentities in
// pkg/molten/agentaccounts/identity.go): the colours the developer picked come first, then each account without one takes
// the first colour left, the usual folder's account (named by this add when the agent has none yet) before the new one.
export function addFormIdentities(input: {
    list: AccountsList;
    agentId: string;
    // The agent has no account yet: the add also names the usual folder's.
    first: boolean;
    name: string;
    currentName: string;
    // The names a note gives while a field is still empty.
    shownName: string;
    shownCurrentName: string;
    draft: IdentityDraft;
    currentDraft: IdentityDraft;
}): AddFormIdentities {
    const { list, agentId, first, draft, currentDraft } = input;
    const existing = accountsOf(list, agentId);
    const currentColor = first ? (currentDraft.color ?? defaultAccountColor(draft.color ? [draft.color] : [])) : "";
    const newColor =
        draft.color ?? defaultAccountColor([...existing.map((a) => a.color), ...(first ? [currentColor] : [])]);
    const identity = resolveDraft(draft, input.name, newColor);
    const currentIdentity = resolveDraft(currentDraft, input.currentName, currentColor);
    const used = usedAccountColors(list, agentId);
    const currentUsed = new Map<string, string[]>();
    if (first) {
        used.set(currentIdentity.color, [input.shownCurrentName]);
        currentUsed.set(identity.color, [input.shownName]);
    }
    return { identity, currentIdentity, used, currentUsed };
}
