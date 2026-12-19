// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// FR-ACCT-015 (#2906): the identity of an account, a colour of eight, a label of 1 to 3 characters or one of eight icons, and
// the editor that sets it: the defaults a new account takes (the twins of the Go ones), the colours another account has, a
// label that is no label, and what the editor draws. Synthetic accounts only.

import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

vi.mock("@/app/store/global", () => ({
    createBlock: async () => "b1",
    getSettingsKeyAtom: () => {
        throw new Error("no settings in a test");
    },
}));
vi.mock("@/app/store/wshrpcutil", () => ({
    TabRpcClient: { wshRpcCall: () => Promise.reject(new Error("no backend")) },
}));
vi.mock("@/app/store/services", () => ({ BlockService: {}, ObjectService: {} }));

import { AccountColors, AccountIconNames, accountColorKey } from "../suite/account-palette";
import { AccountIdentityEditor, AccountIdentityFields } from "./agent-accounts-identity";
import {
    accountLabelLength,
    addFormIdentities,
    applyIdentity,
    defaultAccountColor,
    defaultAccountLabel,
    identityOf,
    resolveDraft,
    usedAccountColors,
    validAccountLabel,
} from "./agent-accounts-identity-model";
import { AccountInfo, AccountsList, accountTagProps } from "./agent-accounts-model";

const account = (id: string, name: string, over: Partial<AccountInfo> = {}): AccountInfo => ({
    id,
    agent: "claude",
    agentname: "Claude Code",
    name,
    folder: id === "perso" ? "" : `/h/.claude-${id}`,
    var: "X",
    defaultfolder: id === "perso",
    color: "1",
    label: name.slice(0, 1).toUpperCase(),
    state: "signedin",
    usedby: {},
    ...over,
});

const perso = account("perso", "Personal", { color: "1" });
const work = account("work", "Work", { color: "2", icon: "briefcase" });
const lab = account("lab", "Lab", { color: "3", label: "LAB" });
const codex = account("main", "Principal", { agent: "codex", agentname: "Codex", color: "1" });
const list: AccountsList = {
    agents: [
        { id: "claude", name: "Claude Code", var: "X", defaultfolder: "/h/.claude", accounts: 3, active: true },
        { id: "codex", name: "Codex", var: "Y", defaultfolder: "/h/.codex", accounts: 1, active: false },
    ],
    accounts: [perso, work, lab, codex],
};

describe("the palette", () => {
    it("has eight colours and eight icons, as the backend's", () => {
        expect(AccountColors).toEqual(["1", "2", "3", "4", "5", "6", "7", "8"]);
        expect(AccountIconNames).toEqual([
            "briefcase",
            "house",
            "user",
            "building",
            "flask",
            "graduation",
            "heart",
            "star",
        ]);
    });

    it("draws a key that is no colour of the palette as the first colour, never as a colour of its own", () => {
        expect(accountColorKey("5")).toBe("5");
        expect(accountColorKey("9")).toBe("1");
        expect(accountColorKey("#ff0000")).toBe("1");
        expect(accountColorKey("")).toBe("1");
        expect(accountColorKey(undefined)).toBe("1");
    });
});

describe("the defaults of a new account", () => {
    it("takes the first colour no other account of the agent has", () => {
        expect(defaultAccountColor([])).toBe("1");
        expect(defaultAccountColor(["1"])).toBe("2");
        expect(defaultAccountColor(["1", "2", "4"])).toBe("3");
        expect(defaultAccountColor(["2", "3"])).toBe("1");
    });

    it("takes the least used colour, the first in the palette's order on a tie, once every colour is taken", () => {
        const all = [...AccountColors];
        expect(defaultAccountColor(all)).toBe("1");
        expect(defaultAccountColor([...all, "1", "2"])).toBe("3");
        expect(defaultAccountColor([...all, ...all.slice(1)])).toBe("1");
    });

    it("ignores a colour that is none of the palette's", () => {
        expect(defaultAccountColor(["x", "", "1"])).toBe("2");
    });

    it("takes the upper-cased first character of the name as its label, a question mark while there is none", () => {
        expect(defaultAccountLabel("work")).toBe("W");
        expect(defaultAccountLabel("  été")).toBe("É");
        expect(defaultAccountLabel("")).toBe("?");
        expect(defaultAccountLabel("   ")).toBe("?");
        expect(defaultAccountLabel(undefined)).toBe("?");
    });

    it("counts a character, not a code unit", () => {
        expect(accountLabelLength("é")).toBe(1);
        expect(accountLabelLength("a😀")).toBe(2);
    });
});

describe("a label", () => {
    it.each([
        ["P", true],
        ["PR", true],
        ["PRO", true],
        [" P ", true],
        ["", false],
        ["   ", false],
        ["PROD", false],
        ["😀😀😀", true],
        ["😀😀😀😀", false],
    ])("%j is valid: %s", (label, valid) => {
        expect(validAccountLabel(label)).toBe(valid);
    });
});

describe("the colours the other accounts use", () => {
    it("lists, per colour, the names of the agent's accounts that carry it, the account being edited left out", () => {
        expect([...usedAccountColors(list, "claude")]).toEqual([
            ["1", ["Personal"]],
            ["2", ["Work"]],
            ["3", ["Lab"]],
        ]);
        expect([...usedAccountColors(list, "claude", "work")]).toEqual([
            ["1", ["Personal"]],
            ["3", ["Lab"]],
        ]);
    });

    it("keeps each agent's colours to itself", () => {
        expect([...usedAccountColors(list, "codex")]).toEqual([["1", ["Principal"]]]);
    });
});

describe("the identity the add form proposes (AC-2)", () => {
    const form = (over: Partial<Parameters<typeof addFormIdentities>[0]> = {}) =>
        addFormIdentities({
            list,
            agentId: "claude",
            first: false,
            name: "Home",
            currentName: "",
            shownName: "Home",
            shownCurrentName: "Usual",
            draft: {},
            currentDraft: {},
            ...over,
        });

    it("gives the new account the first colour the agent's accounts leave free, and its initial", () => {
        const { identity } = form();
        expect(identity).toEqual({ color: "4", label: "H", icon: "" });
    });

    it("follows the name as it is typed, until the label is set by hand", () => {
        expect(form({ name: "Studio" }).identity.label).toBe("S");
        expect(form({ name: "" }).identity.label).toBe("?");
        expect(form({ name: "Studio", draft: { label: "ST" } }).identity.label).toBe("ST");
    });

    it("keeps the colour and the icon the developer chose, whatever the others have", () => {
        const { identity } = form({ draft: { color: "1", icon: "star" } });
        expect(identity).toEqual({ color: "1", label: "H", icon: "star" });
    });

    it("lists the colours of the agent's accounts, with their names, as the colours it avoids", () => {
        expect([...form().used]).toEqual([
            ["1", ["Personal"]],
            ["2", ["Work"]],
            ["3", ["Lab"]],
        ]);
    });

    describe("for an agent with no account yet, which this add names the usual folder's too", () => {
        const none: AccountsList = { agents: list.agents, accounts: [] };
        const first = (over: Partial<Parameters<typeof addFormIdentities>[0]> = {}) =>
            form({ list: none, first: true, currentName: "Usual", ...over });

        it("gives the usual folder's account the first colour and the new one the second, as wavesrv does", () => {
            const rtn = first();
            expect(rtn.currentIdentity).toEqual({ color: "1", label: "U", icon: "" });
            expect(rtn.identity).toEqual({ color: "2", label: "H", icon: "" });
        });

        it("lets the colour picked for the new account push the usual folder's away from it", () => {
            const rtn = first({ draft: { color: "1" } });
            expect(rtn.identity.color).toBe("1");
            expect(rtn.currentIdentity.color).toBe("2");
        });

        it("lets the colour picked for the usual folder's account push the new one away from it", () => {
            const rtn = first({ currentDraft: { color: "2" } });
            expect(rtn.currentIdentity.color).toBe("2");
            expect(rtn.identity.color).toBe("1");
        });

        it("tells each one the colour the other has", () => {
            const rtn = first();
            expect([...rtn.used]).toEqual([["1", ["Usual"]]]);
            expect([...rtn.currentUsed]).toEqual([["2", ["Home"]]]);
        });
    });

    it("keeps only what differs from what the form showed", () => {
        const shown = { color: "4", label: "H", icon: "" };
        expect(applyIdentity({}, shown, shown)).toEqual({});
        expect(applyIdentity({}, shown, { ...shown, color: "6" })).toEqual({ color: "6" });
        expect(applyIdentity({ color: "6" }, { ...shown, color: "6" }, { ...shown, color: "6", icon: "user" })).toEqual(
            {
                color: "6",
                icon: "user",
            }
        );
    });

    it("resolves a draft over the defaults, one part at a time", () => {
        expect(resolveDraft({}, "work", "3")).toEqual({ color: "3", label: "W", icon: "" });
        expect(resolveDraft({ label: "X", icon: "heart" }, "work", "3")).toEqual({
            color: "3",
            label: "X",
            icon: "heart",
        });
    });
});

describe("what a surface hands to the tag", () => {
    it("is the account's identity and the tag's name for assistive technology", () => {
        const t = (key: string, vars?: Record<string, string>) => `${key}:${vars?.name}`;
        expect(accountTagProps(work, t as any)).toEqual({
            color: "2",
            label: "W",
            icon: "briefcase",
            "aria-label": "accounts.tag.label:Work",
        });
        expect(identityOf(perso)).toEqual({ color: "1", label: "P", icon: "" });
    });
});

describe("the editor under an account's row", () => {
    const editor = (account: AccountInfo) =>
        renderToStaticMarkup(<AccountIdentityEditor list={list} account={account} onDone={() => {}} />);

    it("is a group named for the account, with the colour, the label and the icon, a preview, Cancel and Save", () => {
        const html = editor(work);
        expect(html).toContain('role="group" aria-label="Colour and label of Work"');
        expect(html).toContain('data-testid="account-identity"');
        expect(html.match(/role="radio"/g)).toHaveLength(8);
        expect(html).toContain('data-testid="account-label"');
        expect(html.match(/data-testid="account-icon-/g)).toHaveLength(8);
        expect(html).toContain('data-testid="account-identity-preview"');
        expect(html).toContain('data-testid="account-identity-cancel"');
        expect(html).toContain('data-testid="account-identity-save"');
    });

    it("checks the account's own colour and dims the ones the others have, saying which in the tip", () => {
        const html = editor(work);
        const swatches = html.split("<button").filter((s) => s.includes('role="radio"'));
        const checked = swatches.filter((s) => s.includes('aria-checked="true"'));
        expect(checked).toHaveLength(1);
        expect(checked[0]).toContain('data-acct="2"');
        const used = swatches.filter((s) => s.includes('data-used=""'));
        expect(used.map((s) => /data-acct="(\d)"/.exec(s)[1])).toEqual(["1", "3"]);
        expect(html).toContain('data-tip="Used by Personal"');
        expect(html).toContain("dimmed: used by Personal, Lab");
    });

    it("names each swatch by its number, as the colour alone says nothing", () => {
        const html = editor(work);
        for (const key of AccountColors) {
            expect(html).toContain(`aria-label="Colour ${key}"`);
        }
    });

    it("keeps one swatch in the tab order, the checked one", () => {
        const html = editor(work);
        const swatches = html.split("<button").filter((s) => s.includes('role="radio"'));
        expect(swatches.filter((s) => s.includes('tabindex="0"'))).toHaveLength(1);
        expect(swatches.filter((s) => s.includes('tabindex="-1"'))).toHaveLength(7);
    });

    it("holds the account's label, three characters at most, and presses the icon it has", () => {
        const html = editor(lab);
        expect(html).toMatch(/<input[^>]*maxLength="3"[^>]*value="LAB"/);
        expect(html).not.toContain('aria-pressed="true"');
        const withIcon = editor(work);
        expect(withIcon.match(/aria-pressed="true"/g)).toHaveLength(1);
        expect(withIcon).toMatch(/aria-pressed="true"[^>]*data-testid="account-icon-briefcase"/);
    });

    it("previews the tag the account will have, with its icon in place of its label", () => {
        const html = editor(work);
        const preview = html.slice(html.indexOf('data-testid="account-identity-preview"'));
        expect(preview).toContain('data-acct="2"');
        expect(preview).toContain('data-size="md"');
        expect(preview).toContain("<svg");
        expect(preview).toContain("Claude Code ·");
    });

    it("says it stays on this computer", () => {
        expect(editor(work)).toContain("Kept on this computer, like the name.");
    });
});

describe("the fields of the editor", () => {
    const fields = (over: Partial<Parameters<typeof AccountIdentityFields>[0]> = {}) =>
        renderToStaticMarkup(
            <AccountIdentityFields
                agentName="Claude Code"
                name="Home"
                value={{ color: "4", label: "", icon: "" }}
                used={new Map()}
                labelInvalid={false}
                onChange={() => {}}
                {...over}
            />
        );

    it("previews the first letter of the name while the label is empty", () => {
        const html = fields();
        const preview = html.slice(html.indexOf('data-testid="account-identity-preview"'));
        expect(preview).toMatch(/data-acct="4"[^>]*>H<\/span>/);
    });

    it("flags a label that is no label, with a message a screen reader announces", () => {
        const ok = fields();
        expect(ok).not.toContain("aria-invalid");
        expect(ok).not.toContain('role="alert"');
        const bad = fields({ labelInvalid: true });
        expect(bad).toContain('aria-invalid="true"');
        expect(bad).toContain('role="alert"');
        expect(bad).toMatch(/aria-describedby="([^"]+)"[\s\S]*id="\1"/);
    });

    it("says the colours are shared, and with whom, once every colour is taken", () => {
        const used = new Map(AccountColors.map((c) => [c, [`Account ${c}`]] as [string, string[]]));
        const html = fields({ used });
        expect(html).toContain('data-testid="account-colours-shared"');
        expect(html).toContain("Account 4");
    });

    it("says nothing of colours while no other account has one", () => {
        const html = fields();
        expect(html).not.toContain("account-colours-shared");
        expect(html).not.toContain("data-used");
        expect(html).not.toContain("dimmed: used by");
    });
});
