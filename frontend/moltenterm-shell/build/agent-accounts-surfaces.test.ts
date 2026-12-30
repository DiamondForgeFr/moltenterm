// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The agent accounts are one set of pieces, used by every surface that shows them (#2688, epic #2638): the menus come from one
// builder, the choice is the kit's MenuSelectField, the add form is written once, the account a pane's header names comes from
// one rule, and every text says which provider it is about and calls no account default. The guard reads the sources and the
// dictionaries: a surface that writes one of these again fails, and so does a word that calls an account default.

import { readdirSync, readFileSync } from "fs";
import { join, resolve } from "path";
import { describe, expect, it } from "vitest";
import en from "../i18n/locales/en.json";
import fr from "../i18n/locales/fr.json";

const Root = resolve(__dirname, "../../..");
const Shell = "frontend/moltenterm-shell";

function read(path: string): string {
    return readFileSync(join(Root, path), "utf8");
}

// Comments name what they explain: a guard reads the code.
function code(path: string): string {
    return read(path)
        .replace(/\/\*[\s\S]*?\*\//g, "")
        .replace(/(^|[^:"'`\\])\/\/[^\n]*/g, "$1");
}

// Every source of the shell, read while the file is collected: collection has no timeout (#2274).
const Sources: Record<string, string> = {};
for (const rel of readdirSync(join(Root, Shell), { recursive: true }) as string[]) {
    const path = `${Shell}/${rel.split("\\").join("/")}`;
    if (/\.tsx?$/.test(path) && !/\.test\.tsx?$/.test(path) && !path.includes("node_modules")) {
        Sources[path] = code(path);
    }
}

// The pieces of the accounts: the only files that write what the surfaces share.
const Builder = `${Shell}/settings/agent-accounts-menu.ts`;
const Form = `${Shell}/settings/agent-accounts-ui.tsx`;
const Model = `${Shell}/settings/agent-accounts-model.ts`;
const MenuSelectFile = `${Shell}/menu/menu-select.tsx`;
const IsAccountFile = (path: string) => path.startsWith(`${Shell}/settings/agent-accounts`);

// The surfaces: where an account is chosen, added or named.
const Surfaces: Record<string, string> = {
    [`${Shell}/settings/settings-accounts.tsx`]: "Settings › Agents",
    [`${Shell}/workspace-accounts.tsx`]: "the workspace sheet",
    [`${Shell}/contexts/context-accounts.tsx`]: "Manage contexts",
    [`${Shell}/sidebar/sidebar-footer-buttons.tsx`]: "the + menu",
    [`${Shell}/header/header-account.tsx`]: "a pane's header",
    [`${Shell}/sidebar/sidebar-agent-account.tsx`]: "an agent's card",
    [`${Shell}/companion/companion-hero.tsx`]: "the companion",
    [`${Shell}/companion/companion-place.tsx`]: "the companion's account row",
};

function filesWith(pattern: RegExp, except: (path: string) => boolean): string[] {
    return Object.entries(Sources)
        .filter(([path, text]) => !except(path) && pattern.test(text))
        .map(([path]) => path);
}

describe("one builder for every account menu", () => {
    it("builds the rows of an account (its mark, its hint, its sign-in) in one file", () => {
        expect(filesWith(/\bdot:\s*[a-z]*\.?state\b|\baccountMarkKind\(/, (p) => IsAccountFile(p) || p.endsWith("menu-surface.tsx"))).toEqual([]);
        expect(Sources[Builder]).toMatch(/dot: account\.state === "checking" \? undefined : accountMarkKind\(account\)/);
        expect(Sources[Builder]).toMatch(/trail: needsSignIn \? t\("accounts\.signIn\.action"\)/);
    });

    it.each([
        [`${Shell}/workspace-accounts.tsx`, "accountChoiceItems"],
        [`${Shell}/contexts/context-accounts.tsx`, "accountChoiceItems"],
        [`${Shell}/sidebar/sidebar-footer-buttons.tsx`, "newTerminalAccountItems"],
        [`${Shell}/header/header-account.tsx`, "paneAccountMenuItems"],
    ])("%s takes its menu from %s", (path, builder) => {
        expect(Sources[path]).toContain(builder);
        expect(Sources[path]).toMatch(/from "(?:\.\.?\/)+(?:settings\/)?agent-accounts-(?:pane-)?menu"/);
    });

    it("writes the menu's labels nowhere else: the account keys are asked by the pieces of the accounts and their surfaces", () => {
        const askers = filesWith(/\bt\(\s*["']accounts\./, () => false);
        const allowed = new Set([...Object.keys(Surfaces), ...Object.keys(Sources).filter(IsAccountFile), `${Shell}/contexts/context-accounts.tsx`]);
        expect(askers.filter((path) => !allowed.has(path))).toEqual([]);
    });
});

describe("the choice is the kit's menu field", () => {
    it.each([`${Shell}/workspace-accounts.tsx`, `${Shell}/contexts/context-accounts.tsx`])("%s chooses with AccountMenuSelect, never a native select", (path) => {
        expect(Sources[path]).toContain("<AccountMenuSelect");
        expect(Sources[path]).not.toMatch(/<select\b|<SelectField\b/);
    });

    // #2752: the wiring is the app's MenuSelect, which the merged history's filters use too.
    it("is drawn over MenuSelectField of the suite, which owns the frame", () => {
        expect(Sources[Form]).toMatch(/AccountMenuSelect = MenuSelect\b/);
        expect(Sources[MenuSelectFile]).toContain("<MenuSelectField");
        expect(filesWith(/<MenuSelectField\b/, (p) => p.startsWith(`${Shell}/suite/`))).toEqual([MenuSelectFile]);
    });

    it("opens the app's own menu under its button", () => {
        expect(Sources[MenuSelectFile]).toMatch(/ContextMenuModel\.getInstance\(\)\.showContextMenu\(\s*items\(\)/);
    });
});

describe("the add form is written once", () => {
    it("has its fields in one file, and every surface uses its inline form or its dialog", () => {
        expect(filesWith(/account-add-name/, () => false)).toEqual([Form]);
        for (const path of [`${Shell}/settings/settings-accounts.tsx`, `${Shell}/workspace-accounts.tsx`, `${Shell}/contexts/context-accounts.tsx`]) {
            expect(Sources[path], path).toContain("<InlineAddAccount");
        }
        expect(Sources[`${Shell}/settings/agent-accounts-host.tsx`]).toContain("agent-accounts-ui");
    });

    it("asks wavesrv for the account, then for its sign-in, and never takes a credential", () => {
        const text = Sources[Form];
        expect(text).toMatch(/AgentAccounts\.getInstance\(\)\.add\(/);
        expect(text).toMatch(/AccountSignIn\.getInstance\(\)\.start\(/);
        for (const path of Object.keys(Sources).filter(IsAccountFile)) {
            expect(Sources[path], path).not.toMatch(/type="password"|\bpassword\b|\bapiKey\b|\btoken\b/i);
        }
    });
});

describe("the account a pane's header names comes from one rule", () => {
    // The agent's card and the companion read the same rule once, through the account view they share (#2906).
    it("is paneAccountView, called by the header and by the view the card and the companion share", () => {
        expect(filesWith(/\bpaneAccountView\(/, (p) => p === Model).sort()).toEqual([
            `${Shell}/header/panel-header.tsx`,
            `${Shell}/settings/agent-accounts-view.tsx`,
        ]);
    });

    it("is asked of wavesrv only while an agent has two accounts or more", () => {
        expect(Sources[`${Shell}/header/panel-header.tsx`]).toMatch(/const multi = blockId != null && hasMultiAccount\(list\)/);
    });
});

describe("a waiting sign-in is the domino loader, never a spinner or a busy label alone", () => {
    it.each([`${Shell}/settings/agent-accounts-ui.tsx`, `${Shell}/workspace-accounts.tsx`])("%s draws DominoLoader", (path) => {
        expect(Sources[path]).toContain("<DominoLoader");
    });
});

function strings(dict: Record<string, any>, prefix: string): [string, string][] {
    const rtn: [string, string][] = [];
    for (const [key, value] of Object.entries(dict)) {
        const path = prefix ? `${prefix}.${key}` : key;
        if (typeof value === "string") {
            rtn.push([path, value]);
        } else if (value != null && typeof value === "object") {
            rtn.push(...strings(value, path));
        }
    }
    return rtn;
}

const EnglishTexts = strings((en as any).accounts, "accounts");
const FrenchTexts = strings((fr as any).accounts, "accounts");

// The labels that say which agent they are about: they carry {agent}, so Claude Code's account is never confused with Codex's.
const NamesTheAgent = [
    "accounts.sheet.label",
    "accounts.context.label",
    "accounts.plus.newTerminal",
    "accounts.header.info",
    "accounts.header.changeSpace",
    "accounts.header.other",
    "accounts.header.account",
    "accounts.add.menu",
    "accounts.add.title",
    "accounts.signIn.note",
    "accounts.signIn.title",
];

describe("every text of the accounts", () => {
    it("names the provider where a label is about one agent's accounts", () => {
        for (const [dict, texts] of [
            ["en", EnglishTexts],
            ["fr", FrenchTexts],
        ] as const) {
            const byKey = new Map(texts);
            for (const key of NamesTheAgent) {
                expect(byKey.get(key), `${dict} ${key}`).toContain("{agent}");
            }
        }
    });

    it("calls no account default: the word only says a choice is the default one, in the labels that name the agent and in the callout", () => {
        const labels = [
            "accounts.context.label",
            "accounts.header.info",
            "accounts.header.infoLead",
            "accounts.sheet.label",
        ];
        const allowed = [...labels, "accounts.sheet.callout"].sort();
        const english = EnglishTexts.filter(([, value]) => /\bdefault\b/i.test(value));
        expect(english.map(([key]) => key).sort()).toEqual(allowed);
        for (const [key, value] of english.filter(([key]) => labels.includes(key))) {
            expect(value, key).toMatch(/^Default \{agent\} account/);
        }
        expect(english.find(([key]) => key === "accounts.sheet.callout")[1]).toMatch(/^Default for the new terminals/);
        const french = FrenchTexts.filter(([, value]) => /défaut/i.test(value));
        expect(french.map(([key]) => key).sort()).toEqual(allowed);
        for (const [key, value] of french) {
            expect(value, key).toMatch(/par défaut/i);
        }
    });

    it("says the agent's own folder as the usual folder", () => {
        expect((en as any).accounts.usualFolder).toBe("Usual folder");
        expect((fr as any).accounts.usualFolder).toBe("Dossier habituel");
        expect((fr as any).accounts.hint.usual).toBe("dossier habituel");
    });

    it("has no platform's name, and no emoji", () => {
        for (const [key, value] of [...EnglishTexts, ...FrenchTexts]) {
            expect(value, key).not.toMatch(/\b(?:Mac|macOS|Finder|Windows|Explorer|Linux)\b/);
            expect(value, key).not.toMatch(/\p{Extended_Pictographic}/u);
        }
    });

    it("answers in both languages with the same keys", () => {
        expect(FrenchTexts.map(([key]) => key).sort()).toEqual(EnglishTexts.map(([key]) => key).sort());
    });
});
