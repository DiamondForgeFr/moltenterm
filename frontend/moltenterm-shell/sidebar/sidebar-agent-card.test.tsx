// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// #2908 (FR-SHELL-163, DS-SHELL-160): the agent of the side panel is a person's card, not a view's row: a medallion with
// the agent's initial, the provider's mark at its foot and its state on its edge, a sentence on the heat scale, and,
// unfolded, flat rows under small-caps heads with the people around the agent as small portraits. Synthetic agents only;
// the stylesheet is read as text (no browser here), the markup is rendered to a string.

import { initGlobalAtoms } from "@/app/store/global-atoms";
import { globalStore } from "@/app/store/jotaiStore";
import * as WOS from "@/app/store/wos";
import { Provider } from "jotai";
import { readFileSync } from "node:fs";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeAll, describe, expect, it, vi } from "vitest";
import type { LinkedAgentRow } from "../agent-info/agent-info-hooks";
import type { SubagentRow } from "../agent-info/agent-info-model";
import type { AgentStateInfo } from "../agent-state-model";
import enLocale from "../i18n/locales/en.json";
import frLocale from "../i18n/locales/fr.json";
import { LinkedLeaf, SubagentLeaf } from "./sidebar-agent-card";
import { AgentsSection } from "./sidebar-agents";

vi.mock("@/util/fetchutil", () => ({ fetch: () => new Promise(() => {}) }));

// The portrait is drawn by agent-portrait.tsx, for the companion too (#3159).
const Css = ["./sidebar-agents.css", "../agent-portrait.css"]
    .map((file) => readFileSync(new URL(file, import.meta.url), "utf8"))
    .join("\n");
const RowSource = readFileSync(new URL("./sidebar-agents.tsx", import.meta.url), "utf8");

beforeAll(() => {
    initGlobalAtoms({ tabId: "tab-a", windowId: "win-a", clientId: "c", platform: "darwin" } as any);
});

function seedBlock(blockId: string, meta: Record<string, unknown>) {
    globalStore.get(WOS.getWaveObjectAtom(WOS.makeORef("block", blockId)));
    WOS.setObjectValue({ otype: "block", oid: blockId, version: 1, meta } as any);
}

function render(agents: AgentStateInfo[], activeTabId = "tab-a") {
    return renderToStaticMarkup(
        <Provider store={globalStore}>
            <AgentsSection agents={agents} activeTabId={activeTabId} />
        </Provider>
    );
}

function cardOf(html: string, blockId: string): string {
    const start = html.indexOf(`data-block-id="${blockId}"`);
    expect(start, blockId).toBeGreaterThanOrEqual(0);
    const next = html.indexOf('data-testid="sidebar-agent"', start + 1);
    return html.slice(start, next < 0 ? undefined : next);
}

function agent(blockid: string, firstname: string, state: AgentStateInfo["state"], more: Partial<AgentStateInfo> = {}) {
    return {
        blockid,
        tabid: "tab-a",
        workspaceid: "ws1",
        agent: "claude",
        agentname: "Claude Code",
        firstname,
        state,
        version: 1,
        ...more,
    } as AgentStateInfo;
}

// The rule of a selector as the sheet writes it: its declarations.
function rule(selector: string): string {
    const start = Css.indexOf(`\n${selector} {`);
    expect(start, `${selector} has no rule`).toBeGreaterThanOrEqual(0);
    const body = Css.slice(start);
    return body.slice(0, body.indexOf("}"));
}

describe("the folded card (AC-1, AC-2, AC-3)", () => {
    it("is a medallion with the agent's initial, the provider's mark at its foot and its state on its edge", () => {
        const html = render([agent("c1", "Aster", "working", { message: "fixing the tests of #2812" })]);
        const card = cardOf(html, "c1");
        expect(card).toMatch(/class="mt-sb-portrait" aria-hidden="true"[^>]*>A<span class="mt-sb-portrait-pm"/);
        expect(card).toContain('data-testid="provider-mark" data-mark="claude"');
        expect(card).toMatch(
            /class="mt-sb-portrait-state"><span class="df-status-dot[^"]*" aria-hidden="true" data-state="running"/
        );
    });

    it("tells its state as a sentence in capitals, the heat scale's colour being the card's state", () => {
        const working = cardOf(
            render([agent("c1", "Aster", "working", { message: "fixing the tests of #2812" })]),
            "c1"
        );
        expect(working).toContain('mt-sb-agent-ss">Fixing the tests of #2812</span>');
        expect(working).toContain("is-working");
        const waiting = cardOf(render([agent("c2", "Basile", "waiting")]), "c2");
        expect(waiting).toContain('mt-sb-agent-ss">Waiting for you</span>');
        expect(waiting).toContain("is-waiting");
        const idle = cardOf(render([agent("c3", "Denis", "idle")]), "c3");
        expect(idle).toContain('mt-sb-agent-ss">Idle</span>');
    });

    it("keeps each state on its own mark: running, waiting, blocked, ready and a hollow dot", () => {
        const marks = {
            working: "running",
            waiting: "waiting",
            error: "blocked",
            done: "ready",
            idle: "draft",
        } as const;
        for (const [state, mark] of Object.entries(marks)) {
            const card = cardOf(render([agent(`m-${state}`, "Clara", state as AgentStateInfo["state"])]), `m-${state}`);
            expect(card, state).toContain(`data-mark="${mark}"`);
            expect(card, state).toMatch(
                new RegExp(`class="mt-sb-portrait-state"><span class="df-status-dot[^"]*"[^>]*data-state="${mark}"`)
            );
        }
    });

    it("draws the provider's mark for an agent that has one, the generic agent glyph for the others", () => {
        expect(cardOf(render([agent("p1", "Léa", "idle", { agent: "codex" })]), "p1")).toContain('data-mark="codex"');
        // A mark whose provider asks for a bigger size than the slot is never drawn under it.
        const opencode = cardOf(render([agent("p2", "Léa", "idle", { agent: "opencode" })]), "p2");
        expect(opencode).toContain('data-testid="sidebar-agent-provider"');
        expect(opencode).not.toContain('data-testid="provider-mark"');
        const unknown = cardOf(render([agent("p3", "Léa", "idle", { agent: "my-own-cli" })]), "p3");
        expect(unknown).toContain('data-testid="sidebar-agent-provider"');
        expect(unknown).not.toContain('data-testid="provider-mark"');
    });

    it("leaves the account tag's place empty while no agent has two accounts (#2906)", () => {
        const card = cardOf(render([agent("a1", "Clara", "idle")]), "a1");
        expect(card).toContain('<span class="mt-sb-acard-l1"><span class="mt-sb-agent-nm">Clara</span></span>');
    });

    it("is one head the keyboard reaches, whose portrait and marks stay out of its name", () => {
        const card = cardOf(render([agent("k1", "Clara", "working")]), "k1");
        expect(card).toContain('role="button" tabindex="0" class="mt-sb-acard-head"');
        expect(card).toContain('data-testid="sidebar-agent-portrait"');
        expect(card).toMatch(/class="mt-sb-portrait" aria-hidden="true"/);
        expect(card).not.toContain('role="img"');
    });

    it("keeps the fold beside the head, not inside the button, so a press on it never starts the head's drag", () => {
        const card = cardOf(render([agent("k2", "Clara", "working")]), "k2");
        const head = card.indexOf('class="mt-sb-acard-head"');
        const fold = card.indexOf("<button");
        expect(head).toBeGreaterThan(0);
        expect(fold).toBeGreaterThan(head);
        expect(card.slice(head, fold)).not.toContain("<button");
        expect(card.slice(fold)).toMatch(/^<button[^>]*data-testid="sidebar-agent-twisty"/);
        expect(card.slice(head, fold).endsWith("</div>")).toBe(true);
        expect(RowSource).toContain("onMouseDown={(e) => e.stopPropagation()}");
    });

    it("is at most 52 px high folded, with the portrait at 30 px", () => {
        const head = rule(".mt-sb-acard-head");
        expect(head).toContain("min-height: 46px;");
        expect(Number(/min-height: (\d+)px/.exec(head)?.[1])).toBeLessThanOrEqual(52);
        expect(rule(".mt-sb-portrait")).toContain("width: 30px;");
        expect(rule(".mt-sb-portrait")).toContain("height: 30px;");
    });

    it("keeps every feature of the row: twisty, drag, menu, tooltip", () => {
        const card = cardOf(render([agent("f1", "Clara", "working")]), "f1");
        expect(card).toContain('data-testid="sidebar-agent-twisty"');
        expect(card).toContain('aria-expanded="false"');
        expect(card).toContain("Show what Clara is linked to");
        expect(card).toContain('data-agent-drop=""');
        expect(card).toContain('data-testid="sidebar-agent-row"');
        expect(card).toContain("Go to Clara&#x27;s view");
        for (const key of ["Enter", "ArrowRight", "ArrowLeft"]) {
            expect(RowSource).toContain(`"${key}"`);
        }
        expect(RowSource).toContain("onContextMenu={(e) => showAgentRowMenu(e, subject, order, info.blockid)}");
        expect(RowSource).toContain(
            "onMouseDown={editing ? undefined : (e) => order.startDrag(e, info.blockid, order.group)}"
        );
    });

    it("lets the fold's own Enter fold it, and goes to the agent from the head alone", () => {
        expect(RowSource).toContain('(e.key === "Enter" || e.key === " ") && e.target === e.currentTarget');
    });
});

describe("the selected card (AC-6, AC-7)", () => {
    it("tells the head alone with aria-current, and the stylesheet by a data attribute of the card, never the liseré's classes", () => {
        const html = render([agent("s1", "Aster", "working")], "tab-a");
        const card = cardOf(html, "s1");
        expect(card.match(/aria-current="true"/g)).toHaveLength(1);
        expect(card).toMatch(/aria-current="true" data-tip="[^"]*"[^>]*data-testid="sidebar-agent-row"/);
        expect(card.match(/data-current=""/g)).toHaveLength(1);
        expect(html).not.toMatch(/(?<![\w-])mt-selected(?:-action)?(?![\w-])/);
        expect(html).not.toContain("mt-selected-line");
    });

    it("carries nothing when another tab is in front", () => {
        const html = render([agent("s2", "Aster", "working")], "tab-b");
        expect(html).not.toContain("aria-current");
        expect(html).not.toContain("data-current");
    });

    it("raises the card and rings the portrait, in tokens, with no inset line", () => {
        expect(rule(".mt-sb-acard[data-current]")).toContain("box-shadow: var(--mt-shadow-e2);");
        expect(rule(".mt-sb-acard[data-current] .mt-sb-portrait::after")).toContain("border: var(--mt-selected-ring);");
        expect(Css).not.toMatch(/inset 0 -2px/);
    });

    it("keeps the raise under the drop marker of a drag over the selected card", () => {
        expect(rule(".mt-sb-acard[data-current].is-drop-before")).toContain("var(--mt-shadow-e2)");
        expect(rule(".mt-sb-acard[data-current].is-drop-after")).toContain("var(--mt-shadow-e2)");
    });

});

// #2920: the card lets the sidebar's ground through (the theme's surface, the workspace's tint, a see-through window), as
// a view row does. A fill that ends on a surface, or on anything but transparent, paints a slab over that ground.
describe("the card follows the sidebar's ground (#2920)", () => {
    const Fills = [
        ".mt-sb-acard",
        ".mt-sb-acard:hover",
        ".mt-sb-acard[data-current]",
        ".mt-sb-person:hover",
        ".mt-sb-agent-proj",
    ];
    const VeilOverNothing = /^color-mix\(in srgb, var\(--mt-veil\) \d+(?:\.\d+)?%, transparent\)$/;

    function fillOf(selector: string): string {
        const m = /\n\s*background(?:-color)?:\s*([^;]+);/.exec(rule(selector));
        expect(m, `${selector} has no fill`).not.toBeNull();
        return m[1].trim();
    }

    it.each(Fills)("%s is a veil over whatever lies beneath it, never a surface", (selector) => {
        expect(fillOf(selector)).toMatch(VeilOverNothing);
    });

    it("tells an opaque fill from a veil", () => {
        expect("color-mix(in srgb, var(--mt-veil) 4%, var(--mt-surface-0))").not.toMatch(VeilOverNothing);
        expect("var(--mt-surface-2)").not.toMatch(VeilOverNothing);
        expect("color-mix(in srgb, var(--mt-veil) 10%, transparent)").toMatch(VeilOverNothing);
    });

    it("names no ground of its own for the marks to be cut out of", () => {
        expect(Css).not.toMatch(/--mt-sb-(?:acard|person)-ground/);
    });

    it("cuts every mark out with a mask, never a ring of a colour", () => {
        expect(rule(".mt-sb-portrait")).toContain("--mt-sb-portrait-holes: url(");
        expect(rule(".mt-sb-portrait::before")).toContain("mask: var(--mt-sb-portrait-holes)");
        expect(rule(".mt-sb-acard[data-current] .mt-sb-portrait::after")).toContain(
            "mask: var(--mt-sb-portrait-holes)"
        );
        expect(rule(".mt-sb-mini.has-mark::before")).toContain("mask: radial-gradient(");
        expect(rule(".mt-sb-acard-subs > svg")).toContain("mask: radial-gradient(");
        expect(rule(".mt-sb-acard-subs")).toContain("--df-badge-ring: transparent;");
        for (const selector of [".mt-sb-portrait-pm", ".mt-sb-portrait-state", ".mt-sb-mini-state"]) {
            expect(rule(selector), selector).not.toContain("box-shadow");
        }
    });

    it("widens the count's hole when the count takes two digits", () => {
        const html = render([agent("m1", "Aster", "working", { subagents: 12, background: true })]);
        expect(html).toContain('class="mt-sb-acard-subs is-wide"');
        expect(render([agent("m2", "Basile", "working", { subagents: 3, background: true })])).toContain(
            'class="mt-sb-acard-subs"'
        );
    });
});

describe("the portrait is the brass tile's recipe, drawn from its slots (AC-2)", () => {
    it("reads --df-tile-edge, -from, -to and -fg, and no colour of its own", () => {
        for (const selector of [".mt-sb-portrait", ".mt-sb-mini"]) {
            const disc = rule(`${selector}::before`);
            expect(disc, selector).toContain("border: 1px solid var(--df-tile-edge);");
            expect(disc, selector).toContain(
                "linear-gradient(to bottom right, var(--df-tile-from), var(--df-tile-to))"
            );
            expect(rule(selector), selector).toContain("color: var(--df-tile-fg);");
            for (const body of [disc, rule(selector)]) {
                expect(body, selector).not.toMatch(/#[0-9a-fA-F]{3,8}\b|rgba?\(|hsla?\(/);
            }
        }
    });

    it("writes no slot itself", () => {
        expect(Css).not.toMatch(/--df-tile-(?:edge|from|to|fg)\s*:/);
    });

    it("is a round medallion, the card on the panel radius, no radius off the scale", () => {
        expect(rule(".mt-sb-portrait::before")).toContain("border-radius: 9999px;");
        expect(rule(".mt-sb-acard")).toContain("border-radius: var(--mt-radius-panel);");
    });
});

describe("the unfolded card (AC-4, AC-5, AC-8)", () => {
    const Open = { "molten:agenttree": { open: true } };

    it("shows what the agent runs, the people's heads and its two actions, as flat rows", () => {
        seedBlock("u1", Open);
        const card = cardOf(
            render([agent("u1", "Clara", "working", { model: "claude-opus-5-5", effort: "high" })]),
            "u1"
        );
        expect(card).toContain('class="mt-sb-acard-body"');
        expect(card).toContain('data-testid="sidebar-agent-tree"');
        expect(card).toContain(
            '<dt>Runs</dt><dd data-tip="Claude Code · Opus 5.5 · high" data-testid="sidebar-agent-runs">Claude Code · Opus 5.5 · high</dd>'
        );
        expect(card).not.toContain("Working on");
        expect(card).not.toContain("<fieldset");
    });

    it("ends on the terminal button and the link to everything, both the kit's buttons", () => {
        seedBlock("u2", Open);
        const card = cardOf(render([agent("u2", "Clara", "idle")]), "u2");
        const acts = card.slice(card.indexOf('class="mt-sb-acard-acts"'));
        expect(acts).toContain('<button class="molten-btn-icon molten-btn-md"');
        expect(acts).toContain('aria-label="Go to Clara&#x27;s terminal"');
        expect(acts).toContain('data-testid="sidebar-agent-terminal"');
        expect(acts).toContain(
            '<button class="molten-btn-link molten-btn-md molten-tone-accent inline-flex items-center gap-1"'
        );
        expect(acts).toContain("Everything about Clara");
        expect(acts.indexOf("sidebar-agent-terminal")).toBeLessThan(acts.indexOf("sidebar-agent-everything"));
    });

    it("draws no frame of its own: no border on the body, its rows or its heads", () => {
        for (const selector of [
            ".mt-sb-acard-body",
            ".mt-sb-acard-facts",
            ".mt-sb-person",
            ".mt-sb-acard .mt-sb-acard-grp",
            ".mt-sb-acard-acts",
        ]) {
            expect(rule(selector), selector).not.toMatch(/border:\s*(?!0\b|none)\S/);
        }
    });

    it("folds a group on its head, the way it always did, and keeps its count", () => {
        seedBlock("u3", { "molten:agenttree": { open: true, shut: { services: true } } });
        const card = cardOf(render([agent("u3", "Clara", "done", { services: ["Dev server"] })]), "u3");
        expect(card).toContain('class="df-group-header mt-sb-acard-grp" data-form="label"');
        expect(card).toContain('aria-expanded="false" data-testid="sidebar-agent-section-services"');
        expect(card).toContain('<span class="mt-sb-acard-grp-n">1</span>');
        expect(card).not.toContain("sidebar-agent-service-leaf");
    });
});

describe("a person around the agent (AC-4)", () => {
    const now = 100 * 60_000;

    function sub(extra: Partial<SubagentRow> = {}): SubagentRow {
        return {
            id: "s1",
            name: "#2815 Wire the filter into the page",
            kind: "general-purpose",
            model: "",
            state: "working",
            ...extra,
        };
    }

    function leaf(row: SubagentRow): string {
        return renderToStaticMarkup(
            <Provider store={globalStore}>
                <SubagentLeaf row={row} cli="Claude Code" onOpen={() => {}} workspaceId="ws1" blockId="b1" now={now} />
            </Provider>
        );
    }

    it("shows a sub-agent as a small dashed portrait with its mark, its description and its kind and minutes", () => {
        const html = leaf(sub({ started: now - 9 * 60_000 }));
        expect(html).toContain('class="mt-sb-person is-sub-working"');
        expect(html).toContain('class="mt-sb-mini is-sub has-mark" aria-hidden="true"');
        expect(html).toMatch(/class="mt-sb-mini-state"><span class="df-status-dot[^"]*"[^>]*data-state="running"/);
        expect(html).toContain('<span class="mt-sb-person-a">#2815 Wire the filter into the page</span>');
        expect(html).toContain('<span class="mt-sb-person-b">General purpose · 9 min</span>');
    });

    it("ends a finished one on its mark and the word finished, and a failed one on the ember", () => {
        const done = leaf(sub({ state: "done", kind: "explore", name: "Find the labels" }));
        expect(done).toContain("is-sub-done");
        expect(done).toMatch(/data-state="ready"/);
        expect(done).toContain("Exploration · finished");
        const failed = leaf(sub({ state: "error", kind: "worker" }));
        expect(failed).toContain("is-sub-error");
        expect(failed).toMatch(/data-state="blocked"/);
        expect(failed).toContain("Execution · failed");
    });

    it("keeps its tooltip, its test id and its note's place", () => {
        const html = leaf(sub());
        expect(html).toContain('data-testid="sidebar-agent-sub"');
        expect(html).toContain("#2815 Wire the filter into the page\nworking · General purpose · Claude Code");
        expect(html).toContain('data-state="working"');
    });

    const linked: LinkedAgentRow = {
        blockId: "b2",
        dir: "out",
        name: "Aster",
        goal: "#2812 the search tests",
        at: 1,
        count: 1,
        workspaceId: "ws1",
        info: agent("b2", "Aster", "working"),
    };

    function linkedLeaf(row: LinkedAgentRow): string {
        return renderToStaticMarkup(
            <Provider store={globalStore}>
                <LinkedLeaf row={row} workspaceId="ws1" parentId="b1" />
            </Provider>
        );
    }

    it("shows a linked agent as the other agent's medallion, with its state, its name and which way the work went", () => {
        const html = linkedLeaf(linked);
        expect(html).toContain('class="mt-sb-mini has-mark" aria-hidden="true">A<span class="mt-sb-mini-state">');
        expect(html).toMatch(/data-state="running"/);
        expect(html).toContain('<span class="mt-sb-person-a">Aster</span>');
        expect(html).toMatch(/class="mt-sb-person-b is-dir">[\s\S]*work handed over · #2812 the search tests<\/span>/);
        const received = linkedLeaf({ ...linked, dir: "in", name: "Eva", info: agent("b3", "Eva", "idle") });
        expect(received).toContain("work received · #2812 the search tests");
        expect(received).toMatch(/data-state="draft"/);
    });

    it("has no state mark for an agent that cannot be reached, and cannot be gone to", () => {
        const html = linkedLeaf({ ...linked, info: undefined });
        expect(html).not.toContain("mt-sb-mini-state");
        expect(html).not.toContain("has-mark");
        expect(html).toContain("is-static");
        expect(html).toContain('aria-disabled="true"');
    });
});

describe("the words of the card, in both languages (AC-10)", () => {
    it("has every key with the same placeholders", () => {
        for (const dict of [enLocale as any, frLocale as any]) {
            const card = dict.sidebar.agents.card;
            expect(card.workingOn).toBeTypeOf("string");
            expect(card.runs).toBeTypeOf("string");
            expect(card.terminal).toContain("{name}");
        }
        expect((frLocale as any).sidebar.agents.card.terminal).toBe("Aller au terminal de {name}");
    });

    it("writes no literal text in the card's sources", () => {
        const card = readFileSync(new URL("./sidebar-agent-card.tsx", import.meta.url), "utf8");
        const literals = [...card.matchAll(/>\s*([A-Za-z][A-Za-z '’-]{2,})\s*</g)].map((m) => m[1]);
        expect(literals).toEqual([]);
    });
});

// #2933: the name line is only as wide as what it holds, so a share of it cannot cap the name: a 70 % cap cut every
// locked first name although the card had room. The chip gives way first and the name only when it alone outgrows.
describe("the first name on its line (#2933)", () => {
    it("is capped by no share of its own line, and the project chip shrinks before it", () => {
        const name = rule(".mt-sb-agent-nm-line .mt-sb-agent-nm");
        expect(name).not.toMatch(/max-width:\s*\d+%/);
        expect(name).toMatch(/flex:\s*0 1 auto/);
        const chip = rule(".mt-sb-agent-proj");
        const shrink = (body: string) => Number(/flex:\s*0 (\d+) auto/.exec(body)?.[1] ?? "1");
        expect(shrink(chip)).toBeGreaterThan(shrink(name) * 100);
        expect(chip).toMatch(/min-width:\s*\d+(\.\d+)?em/);
    });
});
