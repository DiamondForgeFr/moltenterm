// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The agents at work beside Context (#3211), as the message field draws them: nothing without an agent, the number, the marks of
// one that waits for the developer and of one that failed, what a screen reader and the tip say, the click, and what gives way
// in a narrow field.

import { globalStore } from "@/app/store/jotaiStore";
import { atom, Provider } from "jotai";
import { readFileSync } from "node:fs";
import postcss from "postcss";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { AgentStateInfo } from "../../agent-state-model";
import { runComponent } from "../../component-fixture";
import { I18nModel } from "../../i18n/i18n";
import { ConvSubagent, emptyConversation } from "../conversation-model";
import { AgentsButton, AtWorkDeps } from "./composer-at-work";
import { ComposerFacts, ComposerModel, NoGate } from "./composer-model";
import { ComposerView } from "./composer-view";

vi.mock("react", async (original) => (await import("../../component-fixture")).withHooks(await original<object>()));
vi.mock("jotai", async (original) => (await import("../../component-fixture")).withAtoms(await original<object>()));

const Info: AgentStateInfo = { blockid: "b1", version: 1, agent: "claude", firstname: "Jules", state: "working" };
const Facts: ComposerFacts = { agent: "claude", name: "Jules", working: true, waiting: false, run: "claude|1|1" };

const agents = (count: number, extra: Partial<ConvSubagent> = {}): ConvSubagent[] =>
    Array.from({ length: count }, (_, i) => ({
        id: `s${i}`,
        agentid: `a${i}`,
        description: `#21 Part ${i}`,
        state: "running",
        background: true,
        started: 1000,
        ...extra,
    }));
const broken: ConvSubagent = { id: "f", agentid: "af", state: "failed", started: 1000, ended: 5000 };

type Shown = { subs?: ConvSubagent[]; ended?: boolean; asking?: string[]; seen?: unknown; show?: () => void };

const depsOf = ({ asking, seen = null, show = () => {} }: Shown): AtWorkDeps => ({
    agent: atom({ ...Info, asking }),
    seen: atom(seen),
    show,
});

let sequence = 0;
function field(shown: Shown, facts: Partial<ComposerFacts> = {}): string {
    sequence += 1;
    const model = new ComposerModel(`at-work-${sequence}`, {
        facts: atom({ ...Facts, ...facts }),
        send: () => new Promise(() => {}),
        interrupt: () => new Promise(() => {}),
        now: () => 1000,
        after: () => () => {},
        gotoTerminal: () => {},
        ...NoGate,
        atWork: depsOf(shown),
    });
    const state = {
        ...emptyConversation("ready"),
        context: { percent: 72 },
        subagents: shown.subs ?? [],
        ended: shown.ended === true,
    };
    return renderToStaticMarkup(
        <Provider store={globalStore}>
            <ComposerView model={model} state={state} />
        </Provider>
    );
}

// The element alone: its tag, and the words it shows.
function element(html: string): { tag: string; words: string; marks: string[] } {
    const [, before, after] =
        /(<button(?:(?!<button)[^>])*data-testid="composer-agents"[^>]*>)([\s\S]*?)<\/button>/.exec(html);
    return {
        tag: before,
        words: after.replace(/<[^>]*>/g, "|").replace(/\|+/g, "|"),
        marks: [...after.matchAll(/mt-composer-agents-mark" data-state="(\w+)"/g)].map((m) => m[1]),
    };
}
const nameOf = (tag: string) => /aria-label="([^"]*)"/.exec(tag)?.[1];

afterEach(async () => {
    I18nModel.getInstance().setLanguageSetting("en");
    await I18nModel.getInstance().whenReady();
});

describe("the agents at work, beside Context (#3211)", () => {
    it("shows nothing without an agent at work nor a failure to see", () => {
        for (const subs of [[], undefined, agents(3, { state: "done", ended: 9 }), agents(1, { state: "stopped" })]) {
            expect(field({ subs })).toContain('data-testid="composer-context"');
            expect(field({ subs })).not.toContain("composer-agents");
        }
        expect(field({ subs: agents(3), ended: true })).not.toContain("composer-agents");
        expect(field({ subs: [broken], seen: { f: 5000 } })).not.toContain("composer-agents");
    });

    it("counts every agent at work, right after Context and before the controls", () => {
        const html = field({ subs: [...agents(4), ...agents(1, { id: "done", state: "done", ended: 9 })] });
        const { tag, words, marks } = element(html);
        expect(words).toBe("|Agents |4|");
        expect(marks).toEqual([]);
        expect(tag).toContain('data-working="4"');
        expect(tag).toContain("mt-composer-context");
        expect(nameOf(tag)).toBe("4 agents at work. See the agents.");
        const places = ["composer-context", "composer-agents", "mt-composer-spacer", "composer-stop"];
        expect(places.map((place) => html.indexOf(place)).sort((a, b) => a - b)).toEqual(
            places.map((place) => html.indexOf(place))
        );
    });

    it("says one agent as one", () => {
        expect(nameOf(element(field({ subs: agents(1) })).tag)).toBe("1 agent at work. See the agents.");
    });

    it("marks one that waits for the developer, still counted", () => {
        const { tag, words, marks } = element(field({ subs: agents(5), asking: ["a2"] }));
        expect(words).toBe("|Agents |5|1 waits for you|");
        expect(marks).toEqual(["waiting"]);
        expect(nameOf(tag)).toBe("5 agents at work, 1 waits for you. See the agents.");
    });

    it("marks one that failed until it was seen, with no number when none is at work any more", () => {
        const both = element(field({ subs: [...agents(4), broken], asking: ["a0"] }));
        expect(both.marks).toEqual(["waiting", "blocked"]);
        expect(nameOf(both.tag)).toBe("4 agents at work, 1 waits for you, 1 failed. See the agents.");
        expect(element(field({ subs: [...agents(4), broken], seen: { f: 5000 } })).marks).toEqual([]);
        const alone = element(field({ subs: [broken] }));
        expect(alone.words).toBe("|Agents|1 failed|");
        expect(nameOf(alone.tag)).toBe("1 failed. See the agents.");
    });

    it("has the same words for the screen reader and the tip, in French too", async () => {
        I18nModel.getInstance().setLanguageSetting("fr");
        await I18nModel.getInstance().whenReady();
        const { tag, words } = element(field({ subs: [...agents(5), broken], asking: ["a0"] }));
        expect(words).toBe("|Agents |5|1 vous attend|1 en échec|");
        expect(nameOf(tag)).toBe("5 agents au travail, 1 vous attend, 1 en échec. Voir les agents.");
        expect(tag).toContain(`data-tip="${nameOf(tag)}"`);
    });

    it("is a button that asks for the agents when it is pressed, and for nothing by itself", () => {
        const show = vi.fn();
        const shown = { deps: depsOf({ show }), subagents: agents(2), ended: false };
        const element = AgentsButton(shown) as unknown as { type: (props: unknown) => unknown; props: unknown };
        const button = runComponent(element.type, element.props, globalStore);
        expect(show).not.toHaveBeenCalled();
        const { props } = button.one("composer-agents");
        expect(props.type).toBe("button");
        expect(props.disabled).toBeUndefined();
        expect(props.tabIndex).toBeUndefined();
        props.onClick();
        expect(show).toHaveBeenCalledTimes(1);
        button.unmount();
    });

    it("draws nothing in a field given no window", () => {
        expect(AgentsButton({ subagents: agents(2), ended: false })).toBeNull();
    });
});

describe("a narrow field (#3211)", () => {
    // Read while the file is collected: collection has no timeout.
    const css = postcss.parse(readFileSync(new URL("./composer-at-work.css", import.meta.url), "utf8"));
    const hidden: Record<string, number> = {};
    css.walkAtRules("container", (rule) => {
        const width = Number(/^mt-composer \(max-width: (\d+)px\)$/.exec(rule.params)?.[1]);
        rule.walkRules((inner) => {
            inner.walkDecls("display", (decl) => {
                if (decl.value === "none") {
                    hidden[inner.selector] = width;
                }
            });
        });
    });

    it("drops the words of the marks, then the word of the element, and no figure nor mark", () => {
        expect(Object.keys(hidden).sort()).toEqual([".mt-composer-agents-say", ".mt-composer-agents-word"]);
        expect(hidden[".mt-composer-agents-say"]).toBeGreaterThan(hidden[".mt-composer-agents-word"]);
        // A conversation of 400 px has a field of 358 px.
        expect(hidden[".mt-composer-agents-word"]).toBeGreaterThanOrEqual(358);
    });

    it("holds the words apart from the figure and the marks, so that they can go alone", () => {
        const html = field({ subs: [...agents(5), broken], asking: ["a0"] });
        expect(html).toContain('<span class="mt-composer-agents-word">Agents </span>5</span>');
        expect(html).toMatch(
            /data-state="waiting"><[^>]*>(<[^>]*>)*<span class="mt-composer-agents-say">1 waits for you</
        );
    });
});
