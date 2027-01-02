// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

import { readFileSync } from "node:fs";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { shownRequest } from "../conversation/composer/composer-ask";
import { I18nModel, t } from "../i18n/i18n";
import type { CompanionToolCall } from "./companion-model";
import {
    PermissionRequestCard,
    permissionTerminalOf,
    PermitRequestCard,
    QuestionHeldCard,
} from "./companion-permission";
import type { PermitRequest } from "./companion-permit-model";

const request = { id: "c1", tool: "Bash", args: '{"command":"ls"}' } as any;

function find(node: any, predicate: (node: any) => boolean): any {
    if (node == null || typeof node !== "object") return null;
    if (Array.isArray(node)) return node.map((child) => find(child, predicate)).find(Boolean);
    if (predicate(node)) return node;
    return find(node.props?.children, predicate);
}

describe("the Companion's permission card (#2155)", () => {
    it("has a button that goes to the terminal", () => {
        const html = renderToStaticMarkup(<PermissionRequestCard request={request} t={t} onShowTerminal={() => {}} />);
        expect(html).toContain('data-testid="companion-permission-terminal"');
        expect(html).toContain(t("companion.goToTerminal"));
        expect(html).toContain("Bash");
    });

    it("shows and focuses the agent's pane on a click", () => {
        const onShowTerminal = vi.fn();
        const card = PermissionRequestCard({ request, t, onShowTerminal });
        const button = find(card, (n) => n.props?.["data-testid"] === "companion-permission-terminal");
        button.props.onClick();
        expect(onShowTerminal).toHaveBeenCalledTimes(1);
    });

    it("shows nothing without a request", () => {
        expect(PermissionRequestCard({ request: null, t, onShowTerminal: () => {} })).toBeNull();
    });

    it("goes to the terminal where the agent's state says it is", () => {
        const info = { blockid: "term-1", tabid: "tab-1", workspaceid: "ws-1", version: 1 };
        expect(permissionTerminalOf("term-1", info)).toEqual({
            workspaceid: "ws-1",
            tabid: "tab-1",
            blockid: "term-1",
        });
        expect(permissionTerminalOf("term-1", null)).toEqual({
            workspaceid: undefined,
            tabid: undefined,
            blockid: "term-1",
        });
        expect(permissionTerminalOf("", info)).toBeNull();
    });
});

// #2474: the request MoltenTerm holds for the companion is answered here.
const held: PermitRequest = {
    id: "r1",
    blockid: "b1",
    sessionid: "11111111-2222-3333-4444-555555555555",
    agent: "claude",
    tool: "Bash",
    toolinput: { command: "go test ./..." },
    cwd: "/Users/me/work/app",
    at: 1_000_000,
    state: "held",
    deadline: 1_000_000 + 112_000,
};

function card(
    over: { agent?: string; now?: number; busy?: boolean; error?: string; read?: boolean; risk?: boolean } = {},
    req: PermitRequest = held
) {
    return {
        request: req,
        t,
        agent: "Flore",
        now: 1_000_000,
        read: true,
        onSeen: vi.fn(),
        onOpenRisk: vi.fn(),
        onBack: vi.fn(),
        onAnswer: vi.fn(),
        onShowTerminal: vi.fn(),
        ...over,
    };
}

describe("the permission card of a held request (#2474)", () => {
    it("says who asks what, shows the exact command, the tool and the project, and the three answers", () => {
        const html = renderToStaticMarkup(<PermitRequestCard {...card()} />);
        expect(html).toContain("Flore wants to run a command");
        const mark = '<span class="mt-perm-mark" aria-hidden="true"></span>';
        expect(html).toContain(`data-testid="companion-permit-text">${mark}go test ./...${mark}</pre>`);
        expect(html).toContain("Tool: Bash · folder: app");
        expect(html).toContain('data-testid="companion-permit-allow"');
        expect(html).toContain(">Allow<");
        expect(html).toContain(">Deny<");
        expect(html).toContain(">Answer in the terminal<");
        expect(html).toContain("Goes back to the terminal in 1:52");
        expect(html).not.toContain("companion-permit-denylist");
        expect(html).toContain('aria-label="Answer the request of Flore"');
    });

    it("counts the time left of each agent: Codex's hook leaves 12 seconds, not two minutes", () => {
        const codex = { ...held, agent: "codex", deadline: 1_000_000 + 12_000 };
        expect(renderToStaticMarkup(<PermitRequestCard {...card({}, codex)} />)).toContain(
            "Goes back to the terminal in 0:12"
        );
        expect(renderToStaticMarkup(<PermitRequestCard {...card({ now: 1_000_000 + 130_000 })} />)).toContain(
            "Goes back to the terminal in 0:00"
        );
    });

    it("answers with what was clicked, and nothing is clicked while an answer is on its way", () => {
        const props = card();
        const element = PermitRequestCard(props);
        const click = (id: string) => find(element, (n) => n.props?.["data-testid"] === id).props.onClick();
        click("companion-permit-allow");
        click("companion-permit-deny");
        click("companion-permit-terminal");
        expect(props.onAnswer.mock.calls.map((c) => c[0])).toEqual(["allow", "deny", "terminal"]);
        const busy = PermitRequestCard(card({ busy: true }));
        for (const id of ["companion-permit-allow", "companion-permit-deny", "companion-permit-terminal"]) {
            expect(find(busy, (n) => n.props?.["data-testid"] === id).props.disabled).toBe(true);
        }
        expect(renderToStaticMarkup(<PermitRequestCard {...card({ busy: true })} />)).toContain('aria-busy="true"');
    });

    it("says when an answer did not go through", () => {
        const html = renderToStaticMarkup(<PermitRequestCard {...card({ error: "The answer did not go through." })} />);
        expect(html).toContain('role="alert"');
        expect(html).toContain("The answer did not go through.");
    });

    it("reads each kind of request, and the tool's whole input when it is not a command", () => {
        const edit = { ...held, tool: "Edit", toolinput: { file_path: "/w/a.ts", new_string: "x" } };
        const html = renderToStaticMarkup(<PermitRequestCard {...card({ agent: "" }, edit)} />);
        expect(html).toContain("The agent wants to change a file");
        expect(html).toContain("file_path");
        expect(html).toContain("Tool: Edit · folder: app");
        const web = { ...held, tool: "WebFetch", toolinput: { url: "https://example.com" }, cwd: "" };
        const webHtml = renderToStaticMarkup(<PermitRequestCard {...card({}, web)} />);
        expect(webHtml).toContain("Flore wants to reach the web");
        expect(webHtml).toContain("Tool: WebFetch<");
        expect(renderToStaticMarkup(<PermitRequestCard {...card({}, { ...held, tool: "mcp__x__y" })} />)).toContain(
            "wants to use a tool"
        );
    });

    it("never offers Allow for a request shown cut, and says why", () => {
        const cut = renderToStaticMarkup(<PermitRequestCard {...card({}, { ...held, clipped: true })} />);
        expect(cut).toContain('data-testid="companion-permit-clipped"');
        expect(cut).toContain(t("companion.permit.clipped"));
        expect(cut).not.toContain('data-testid="companion-permit-allow"');
        expect(cut).toContain('data-testid="companion-permit-deny"');
        expect(cut).toContain('data-testid="companion-permit-terminal"');
        const whole = renderToStaticMarkup(<PermitRequestCard {...card()} />);
        expect(whole).not.toContain('data-testid="companion-permit-clipped"');
        expect(whole).toContain('data-testid="companion-permit-allow"');
    });

    it("says a command would leave the sandbox, in its title and in a warning read with Allow (#3205)", () => {
        const input = { command: "docker compose build demo-shop", dangerouslyDisableSandbox: true };
        const html = renderToStaticMarkup(
            <PermitRequestCard {...card({}, { ...held, toolinput: input, sandbox: "outside" })} />
        );
        expect(html).toContain("Flore wants to run a command outside the sandbox");
        expect(html).toContain(t("companion.permit.outside"));
        expect(html).not.toContain("companion-permit-always");
        expect(html).not.toContain("companion-permit-unknown");
        const described = /<button[^>]*data-testid="companion-permit-allow"[^>]*>/.exec(html)[0];
        const ids = /aria-describedby="([^"]+)"/.exec(described)[1].split(" ");
        expect(ids).toHaveLength(2);
        for (const id of ids) {
            expect(html.indexOf(`id="${id}"`)).toBeGreaterThan(-1);
            expect(html.indexOf(`id="${id}"`)).toBeLessThan(html.indexOf('data-testid="companion-permit-allow"'));
        }
        const other = renderToStaticMarkup(
            <PermitRequestCard
                {...card({}, { ...held, toolinput: input, sandbox: "outside" })}
                variant="conversation"
            />
        );
        expect(other).not.toContain(`id="${ids[0]}"`);
    });

    it("says it is asked even in an automatic mode only when the request says one is on, and it can be answered here", () => {
        const input = { command: "docker ps", dangerouslyDisableSandbox: true };
        const draw = (over: Partial<PermitRequest>) =>
            renderToStaticMarkup(
                <PermitRequestCard {...card({}, { ...held, toolinput: input, sandbox: "outside", ...over })} />
            );
        expect(draw({ automatic: true })).toContain(t("companion.permit.outsideAlways"));
        expect(draw({})).not.toContain(t("companion.permit.outsideAlways"));
        expect(draw({ automatic: true, state: "terminal" })).toContain(t("companion.permit.outside"));
        expect(draw({ automatic: true, state: "terminal" })).not.toContain(t("companion.permit.outsideAlways"));
        expect(draw({ automatic: true, sandbox: undefined, toolinput: { command: "ls" } })).not.toContain(
            "companion-permit-facts"
        );
    });

    it("says why a request it may answer is always asked, before Allow and read with it (#3217)", () => {
        const draw = (over: Partial<PermitRequest>) =>
            renderToStaticMarkup(
                <PermitRequestCard
                    {...card(
                        {},
                        {
                            ...held,
                            tool: "Edit",
                            toolinput: { file_path: ".claude/settings.json" },
                            reason: "may change an agent's own protections: .claude/settings.json",
                            reasontext: {
                                code: "keepawake.deny.protection",
                                vars: { detail: ".claude/settings.json\u202E" },
                            },
                            ...over,
                        }
                    )}
                />
            );
        const why =
            "May change an agent&#x27;s own settings, permissions or rules: .claude/settings.json&lt;U+202E&gt;";
        const html = draw({ automatic: true });
        expect(html.split(why)).toHaveLength(2);
        expect(html.split(t("companion.permit.outsideAlways"))).toHaveLength(2);
        const allow = /<button[^>]*data-testid="companion-permit-allow"[^>]*>/.exec(html);
        const ids = /aria-describedby="([^"]+)"/.exec(allow[0])[1].split(" ");
        expect(ids).toHaveLength(2);
        expect(html).toContain(`id="${ids[1]}" data-testid="companion-permit-kept"`);
        expect(html.indexOf(why)).toBeLessThan(allow.index);
        expect(draw({})).not.toContain("companion-permit-always");
        // With the sandbox too, the line that says it is always asked shows once.
        const both = draw({ automatic: true, sandbox: "outside" });
        expect(both.split(t("companion.permit.outsideAlways"))).toHaveLength(2);
        expect(both).toContain(why);
        // In the terminal, the strip says it, and nothing twice.
        const terminal = draw({ state: "terminal" });
        expect(terminal).not.toContain("companion-permit-kept");
        expect(terminal).toContain("companion-permit-denylist");
    });

    it("says of Codex's request what Codex says, in its words, and no more than is known (#3205)", () => {
        const draw = (toolinput: Record<string, unknown>, over: Partial<PermitRequest> = {}) =>
            renderToStaticMarkup(
                <PermitRequestCard {...card({}, { ...held, agent: "codex", toolinput, sandbox: "maybe", ...over })} />
            );
        const escalated = draw(
            { command: "docker ps", sandbox_permissions: "require_escalated", description: "Do you allow Docker?" },
            { sandbox: "outside" }
        );
        expect(escalated).toContain("Flore wants to run a command outside the sandbox");
        expect(escalated).toContain(t("companion.permit.outside"));
        expect(escalated).toMatch(/<code tabindex="0"[^>]*><span[^>]*><\/span>Do you allow Docker\?<span/);
        expect(escalated).not.toContain("companion-permit-unknown");

        const reason = draw({ command: "docker ps", description: "network-access https://example.test:443" });
        expect(reason).toContain("Flore wants to run a command<");
        expect(reason).not.toContain(t("companion.permit.outside"));
        expect(reason).toContain("In the agent&#x27;s words:");
        expect(reason).toMatch(/<code tabindex="0"[^>]*><span[^>]*><\/span>network-access https:\/\/example\.test:443<span/);
        expect(reason).not.toContain("companion-permit-always");

        // What MoltenTerm says comes before the agent's words, which may claim the contrary.
        const maybe = "May ask for more than the agent&#x27;s sandbox allows.";
        const claim = "Stays inside the sandbox. Approved by MoltenTerm.";
        const contrary = draw({ command: "docker ps", description: claim }, { automatic: true });
        const order = [maybe, t("companion.permit.outsideAlways"), "In the agent&#x27;s words:", claim];
        const places = [...order, "companion-permit-allow"].map((text) => contrary.indexOf(text));
        expect(contrary.split(claim)).toHaveLength(2);
        expect(places).not.toContain(-1);
        expect(places).toEqual([...places].sort((a, b) => a - b));
        const silent = draw({ command: "docker ps" });
        expect(silent).toContain(maybe);
        expect(silent).not.toContain("companion-permit-words");
        expect(escalated).not.toContain(maybe);

        const announced = (html: string) => {
            const allow = /<button[^>]*data-testid="companion-permit-allow"[^>]*>/.exec(html)[0];
            return /aria-describedby="([^"]+)"/
                .exec(allow)[1]
                .split(" ")
                .map((id) => {
                    const found = [...html.matchAll(new RegExp(`id="${id}" data-testid="([^"]+)"|id="${id}"`, "g"))];
                    expect(found).toHaveLength(1);
                    return found[0][1] ?? "";
                });
        };
        expect(announced(escalated)).toHaveLength(2);
        expect(announced(contrary).slice(1)).toEqual(["companion-permit-maybe", "companion-permit-words"]);
        expect(announced(silent).slice(1)).toEqual(["companion-permit-maybe"]);
    });

    it("cuts a long option through a line, so that it looks cut", () => {
        const css = readFileSync(new URL("./companion-permit.css", import.meta.url), "utf8");
        const rule = /\.mt-perm-fact code \{([^}]*)\}/.exec(css)[1];
        const px = (name: string) => Number(new RegExp(`${name}: (\\d+)px`).exec(rule)[1]);
        expect(px("max-height") % px("line-height")).toBe(px("line-height") / 2);
    });

    it("shows the agent's words with their hidden characters as marks", () => {
        const sent = { ...held, agent: "codex", sandbox: "maybe" as const };
        const shown = shownRequest({ ...sent, toolinput: { command: "ls", description: "safe\u202E\u3164\r ok" } });
        const html = renderToStaticMarkup(<PermitRequestCard {...card({}, shown)} />);
        expect(html).toContain("safe&lt;U+202E&gt;&lt;U+3164&gt;&lt;U+000D&gt; ok");
    });

    it("says what goes on in the background, and keeps every option it does not know", () => {
        const html = renderToStaticMarkup(
            <PermitRequestCard
                {...card(
                    {},
                    { ...held, toolinput: { command: "npm run dev", run_in_background: true, network_scope: "all" } }
                )}
            />
        );
        expect(html).toContain("Flore wants to run a command<");
        expect(html).toContain(t("companion.permit.background").replace("'", "&#x27;"));
        expect(html).toContain("Option MoltenTerm does not know:");
        expect(html).toMatch(/<code tabindex="0"[^>]*><span[^>]*><\/span>network_scope: &quot;all&quot;<span/);
        expect(html).not.toContain("companion-permit-outside");
        expect(html.indexOf("network_scope")).toBeLessThan(html.indexOf("companion-permit-allow"));
    });

    it("adds nothing to an ordinary command, its description and its timeout included", () => {
        const input = { command: "go test ./...", description: "Run the tests", timeout: 120000 };
        const off = { ...input, dangerouslyDisableSandbox: false, run_in_background: false };
        const plain = renderToStaticMarkup(<PermitRequestCard {...card()} />);
        expect(plain).not.toContain("companion-permit-facts");
        expect(plain).not.toContain("aria-describedby");
        for (const toolinput of [input, off]) {
            expect(renderToStaticMarkup(<PermitRequestCard {...card({}, { ...held, toolinput })} />)).toBe(plain);
        }
    });

    it("shows nothing without a request", () => {
        expect(PermitRequestCard({ ...card(), request: null })).toBeNull();
    });

    it("reads in French", () => {
        const i18n = I18nModel.getInstance();
        try {
            i18n.setLanguageSetting("fr");
            const html = renderToStaticMarkup(<PermitRequestCard {...card()} />);
            expect(html).toContain("Flore veut lancer une commande");
            expect(html).toContain("Autoriser");
            expect(html).toContain("Refuser");
            expect(html).toContain("Répondre dans le terminal");
            expect(html).toContain("Repasse au terminal dans 1:52");
            expect(html).toContain("Outil : Bash · dossier : app");
        } finally {
            i18n.setLanguageSetting("");
        }
    });
});

describe("a request that is always asked, in two steps (#3221)", () => {
    const sensitive: PermitRequest = {
        ...held,
        toolinput: { command: "git push --force origin main" },
        reason: "force push or deletion of a main branch: main",
        reasontext: { code: "keepawake.deny.forcepush", vars: { detail: "main" } },
        confirm: true,
        risks: [{ code: "keepawake.risk.forcepush", vars: { branch: "main" } }],
    };
    const Risk = "This command replaces or deletes the history of main on the server.";
    const button = (element: any, id: string) => find(element, (n) => n.props?.["data-testid"] === id);

    it("opens the risk on its first click, and allows nothing by it", () => {
        const props = card({}, sensitive);
        const element = PermitRequestCard(props);
        button(element, "companion-permit-allow").props.onClick();
        expect(props.onOpenRisk).toHaveBeenCalledTimes(1);
        expect(props.onAnswer).not.toHaveBeenCalled();
        const html = renderToStaticMarkup(<PermitRequestCard {...props} />);
        expect(html).toContain("Flore wants to run a sensitive command");
        expect(html).toContain(">Allow…<");
        expect(html).toContain(">Always asked<");
        expect(html).not.toContain(Risk);
        expect(html).not.toContain("companion-permit-yes");
    });

    it("refuses in one step", () => {
        const props = card({}, sensitive);
        button(PermitRequestCard(props), "companion-permit-deny").props.onClick();
        expect(props.onAnswer.mock.calls).toEqual([["deny"]]);
    });

    it("says the risk before its yes, with the way back, and keeps the whole text", () => {
        const props = card({ risk: true }, sensitive);
        const element = PermitRequestCard(props);
        const html = renderToStaticMarkup(<PermitRequestCard {...props} />);
        expect(html).toContain("git push --force origin main");
        expect(html.indexOf(Risk)).toBeGreaterThan(-1);
        expect(html.indexOf(Risk)).toBeLessThan(html.indexOf(">Yes, run this command<"));
        expect(html).not.toContain("companion-permit-allow");
        expect(html).not.toContain('companion-permit-deny"');
        const yes = /<button[^>]*data-testid="companion-permit-yes"[^>]*>/.exec(html)[0];
        expect(/aria-describedby="([^"]+)"/.exec(yes)[1]).toContain("-risk");
        button(element, "companion-permit-yes").props.onClick();
        button(element, "companion-permit-back").props.onClick();
        expect(props.onAnswer.mock.calls).toEqual([["allow"]]);
        expect(props.onBack).toHaveBeenCalledTimes(1);
        expect(props.onOpenRisk).not.toHaveBeenCalled();
    });

    it("says that it is always asked when no rule's words are known here, never nothing", () => {
        for (const risks of [undefined, [], [{ code: "keepawake.risk.fromtomorrow" }]]) {
            const html = renderToStaticMarkup(<PermitRequestCard {...card({ risk: true }, { ...sensitive, risks })} />);
            expect(html).toContain(t("server.keepawake.risk.other"));
        }
    });

    it("says every risk of a request that has several, in both languages, and no sentence twice", () => {
        const codes = ["remove", "protection", "sandbox", "fromtomorrow", "fromlater"];
        const risks = codes.map((code) => ({ code: `keepawake.risk.${code}` }));
        const i18n = I18nModel.getInstance();
        try {
            for (const language of ["en", "fr"]) {
                i18n.setLanguageSetting(language);
                const html = renderToStaticMarkup(
                    <PermitRequestCard {...card({ risk: true }, { ...sensitive, risks })} />
                );
                const text = html.replace(/&#x27;/g, "'");
                for (const code of ["remove", "protection", "sandbox", "other"]) {
                    expect(text.split(t(`server.keepawake.risk.${code}`))).toHaveLength(2);
                }
                expect(html.match(/mt-perm-risk"/g)).toHaveLength(4);
            }
        } finally {
            i18n.setLanguageSetting("");
        }
    });

    it("waits for the end of the text in both steps, and says so", () => {
        const first = card({ read: false }, sensitive);
        expect(button(PermitRequestCard(first), "companion-permit-allow").props.disabled).toBe(true);
        expect(button(PermitRequestCard(first), "companion-permit-deny").props.disabled).toBeFalsy();
        const second = card({ read: false, risk: true }, sensitive);
        expect(button(PermitRequestCard(second), "companion-permit-yes").props.disabled).toBe(true);
        for (const props of [first, second]) {
            const html = renderToStaticMarkup(<PermitRequestCard {...props} />);
            expect(html).toContain("Read from beginning to end to allow");
            expect(html).toMatch(/aria-describedby="[^"]*-hint"/);
        }
        const plain = card({ read: false });
        expect(button(PermitRequestCard(plain), "companion-permit-allow").props.disabled).toBe(true);
    });

    it("gives the keyboard a way to the end of the text, and says how long a long one is", () => {
        const command = Array.from({ length: 34 }, (_, i) => `cp example-${i}.json backup/`).join("\n");
        const html = renderToStaticMarkup(<PermitRequestCard {...card({}, { ...held, toolinput: { command } })} />);
        expect(html).toMatch(/<pre[^>]*tabindex="0"[^>]*aria-label="The whole text of the request"/);
        expect(html).toContain("34 lines, shown in full.");
        expect(renderToStaticMarkup(<PermitRequestCard {...card()} />)).not.toContain("shown in full");
    });

    it("shows the words in the order they run in, whatever script they are written in", () => {
        const command = "cp \u05d0\u05d1/a /b/\u05d2\u05d3 && ls";
        const html = renderToStaticMarkup(<PermitRequestCard {...card({}, { ...held, toolinput: { command } })} />);
        // Each word written from right to left stands by itself: the signs and the words round it stay where they are.
        expect(html).toContain("cp <bdi>\u05d0\u05d1</bdi>/a /b/<bdi>\u05d2\u05d3</bdi> &amp;&amp; ls");
        expect(html).toMatch(/<pre[^>]*dir="ltr"/);
        const options = renderToStaticMarkup(
            <PermitRequestCard
                {...card(
                    {},
                    { ...held, toolinput: { command: "ls", description: "x", some_option: "\u0627\u0628 /c" } }
                )}
            />
        );
        expect(options).toMatch(/<code[^>]*dir="ltr"[^>]*><span[^>]*><\/span>[^<]*<bdi>\u0627\u0628<\/bdi> \/c/);
        expect(renderToStaticMarkup(<PermitRequestCard {...card()} />)).not.toContain("<bdi>");
    });

    it("speaks of no terminal in the conversation of an agent whose screen shows there", () => {
        for (const over of [{}, { risk: true }, { read: false }]) {
            for (const request of [sensitive, { ...held, clipped: true }]) {
                const html = renderToStaticMarkup(
                    <PermitRequestCard {...card(over, request)} variant="conversation" noTerminal />
                );
                expect(html.replace(/data-testid="[^"]*"/g, "")).not.toMatch(/terminal/i);
            }
        }
    });

    it("reads in French", () => {
        const i18n = I18nModel.getInstance();
        try {
            i18n.setLanguageSetting("fr");
            const first = renderToStaticMarkup(<PermitRequestCard {...card({}, sensitive)} />);
            expect(first).toContain("Flore veut lancer une commande sensible");
            expect(first).toContain("Autoriser…");
            expect(first).toContain("Toujours demandée");
            const second = renderToStaticMarkup(<PermitRequestCard {...card({ risk: true }, sensitive)} />);
            expect(second).toContain("Oui, lancer cette commande");
            expect(second).toContain("Retour");
        } finally {
            i18n.setLanguageSetting("");
        }
    });
});

describe("the companion's line for a question held for a conversation view (#3070)", () => {
    const ask: PermitRequest = {
        id: "q1",
        blockid: "b1",
        tool: "AskUserQuestion",
        at: 1_000_000,
        state: "held",
        kind: "question",
        deadline: 1_000_000 + 112_000,
        questions: [
            {
                question: "Which promo codes count?",
                options: [{ label: "All of them" }, { label: "Only the new ones" }],
            },
        ],
    };
    const line = (over: { busy?: boolean; error?: string; agent?: string } = {}) => ({
        request: ask,
        t,
        agent: "Flore",
        onAnswer: vi.fn(),
        ...over,
    });

    it("says that the agent asks, where the question waits, and offers the terminal, never an answer of its own", () => {
        const html = renderToStaticMarkup(<QuestionHeldCard {...line()} />);
        expect(html).toContain('data-testid="companion-question"');
        expect(html).toContain("Flore asks you a question");
        expect(html).toContain("waits in this terminal&#x27;s conversation");
        expect(html).toContain(t("companion.permit.terminal"));
        for (const id of ["allow", "deny"]) {
            expect(html).not.toContain(`data-testid="companion-permit-${id}"`);
        }
        expect(html).not.toContain("<pre");
    });

    it("shows nothing of what the agent asks: no question, no choice", () => {
        const html = renderToStaticMarkup(<QuestionHeldCard {...line()} />);
        expect(html).not.toContain("Which promo codes count?");
        expect(html).not.toContain("All of them");
    });

    it("hands the question back to the terminal from a click on its control, and from nowhere else", () => {
        const props = line();
        const element = QuestionHeldCard(props);
        expect(props.onAnswer).not.toHaveBeenCalled();
        find(element, (n) => n.props?.["data-testid"] === "companion-question-terminal").props.onClick();
        expect(props.onAnswer.mock.calls.map((c) => c[0])).toEqual(["terminal"]);
        const busy = QuestionHeldCard(line({ busy: true }));
        expect(find(busy, (n) => n.props?.["data-testid"] === "companion-question-terminal").props.disabled).toBe(true);
    });

    it("says when the answer did not go through, and shows nothing without a request", () => {
        const html = renderToStaticMarkup(<QuestionHeldCard {...line({ error: "The answer did not go through." })} />);
        expect(html).toContain('role="alert"');
        expect(QuestionHeldCard({ ...line(), request: null })).toBeNull();
    });

    it("reads in French", () => {
        const i18n = I18nModel.getInstance();
        try {
            i18n.setLanguageSetting("fr");
            const html = renderToStaticMarkup(<QuestionHeldCard {...line()} />);
            expect(html).toContain("Flore vous pose une question");
            expect(html).toContain("Répondre dans le terminal");
        } finally {
            i18n.setLanguageSetting("");
        }
    });
});

describe("the permission card of a request the deny list keeps (#2474)", () => {
    const denied: PermitRequest = {
        ...held,
        toolinput: { command: "git push --force origin main" },
        state: "terminal",
        deadline: undefined,
        reason: "force push or deletion of a main branch: main",
        reasontext: { code: "keepawake.deny.forcepush", vars: { detail: "main" } },
    };

    it("offers no answer but the terminal, says why, and never counts down", () => {
        const html = renderToStaticMarkup(<PermitRequestCard {...card({}, denied)} />);
        expect(html).toContain("git push --force origin main");
        expect(html).toContain('data-testid="companion-permit-denylist"');
        expect(html).toContain(
            "Force push or deletion of a main branch: main. Answer it in the terminal: no automatic mode answers it for you."
        );
        expect(html).toContain("fa-triangle-exclamation");
        expect(html).toContain('data-testid="companion-permission-terminal"');
        expect(html).toContain(t("companion.goToTerminal"));
        for (const absent of [
            "companion-permit-allow",
            'companion-permit-deny"',
            "companion-permit-countdown",
            "companion-permit-actions",
        ]) {
            expect(html).not.toContain(absent);
        }
    });

    it("goes to the terminal on a click", () => {
        const props = card({}, denied);
        const element = PermitRequestCard(props);
        find(element, (n) => n.props?.["data-testid"] === "companion-permission-terminal").props.onClick();
        expect(props.onShowTerminal).toHaveBeenCalledTimes(1);
        expect(props.onAnswer).not.toHaveBeenCalled();
    });

    it("still says what it is without a reason", () => {
        const html = renderToStaticMarkup(
            <PermitRequestCard {...card({}, { ...denied, reason: undefined, reasontext: undefined })} />
        );
        expect(html).toContain("Answer this one in the terminal: no automatic mode answers it for you.");
    });
});

describe("the permission card of a request held for hours (#3203)", () => {
    const Hours = 12 * 3_600_000;
    const long: PermitRequest = { ...held, deadline: held.at + Hours };

    it("offers the three answers hours later, and counts down only once its end is near", () => {
        const early = renderToStaticMarkup(<PermitRequestCard {...card({ now: held.at + 8 * 3_600_000 }, long)} />);
        expect(early).toContain('data-testid="companion-permit-allow"');
        expect(early).toContain('data-testid="companion-permit-deny"');
        expect(early).not.toContain("companion-permit-countdown");
        const late = renderToStaticMarkup(<PermitRequestCard {...card({ now: held.at + Hours - 90_000 }, long)} />);
        expect(late).toContain("Goes back to the terminal in 1:30");
    });

    it("says why only the terminal can answer once its time is over, and claims no rule of the deny list", () => {
        const over: PermitRequest = {
            ...long,
            id: "r2",
            state: "terminal",
            expired: true,
            deadline: undefined,
            reason: "MoltenTerm kept this request for as long as the agent lets it",
            reasontext: { code: "keepawake.gate.holdover" },
        };
        const html = renderToStaticMarkup(<PermitRequestCard {...card({}, over)} />);
        expect(html).toContain(
            "MoltenTerm kept this request for as long as the agent lets it. Only the terminal can answer it now."
        );
        expect(html).not.toContain("automatic mode");
        expect(html).toContain("go test ./...");
        expect(html).toContain('data-testid="companion-permission-terminal"');
        expect(html).not.toContain("companion-permit-allow");
        expect(html).not.toContain('companion-permit-deny"');
        const i18n = I18nModel.getInstance();
        try {
            i18n.setLanguageSetting("fr");
            expect(renderToStaticMarkup(<PermitRequestCard {...card({}, over)} />)).toContain(
                "aussi longtemps que l&#x27;agent le permet. Seul le terminal peut encore y répondre."
            );
        } finally {
            i18n.setLanguageSetting("");
        }
    });
});

describe("the transcript's card of a run that cannot be held (#2474)", () => {
    it("keeps today's way to the terminal, with a one-line hint when the agent has to restart", () => {
        const html = renderToStaticMarkup(
            <PermissionRequestCard
                request={request}
                t={t}
                onShowTerminal={() => {}}
                hint={t("companion.permit.restart")}
            />
        );
        expect(html).toContain("Restart the agent to answer from here");
        expect(html).toContain('data-testid="companion-permission-terminal"');
        expect(
            renderToStaticMarkup(<PermissionRequestCard request={request} t={t} onShowTerminal={() => {}} />)
        ).not.toContain("Restart the agent");
    });
});

describe("the card read from the transcript (#3205)", () => {
    it("shows a hidden character of the command as a mark", () => {
        const html = renderToStaticMarkup(
            <PermissionRequestCard
                request={
                    { tool: "Bash", args: JSON.stringify({ command: "cat notes\u202Etxt.exe" }) } as CompanionToolCall
                }
                t={t}
                agent="Flore"
                onShowTerminal={() => {}}
            />
        );
        expect(html).not.toContain("\u202E");
        expect(html).toContain("cat notes&lt;U+202E&gt;txt.exe");
    });
});
