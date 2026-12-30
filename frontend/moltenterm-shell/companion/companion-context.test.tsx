// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The companion's Context block as the suite draws it (FR-LRN-009, #3041): the total and its gauge, the parts and their lists, the
// switches, the change that waits for the next start, the question before the conversation is emptied, and what an agent does
// not tell, said as such. In a plain Node environment, on invented contexts.

import { globalStore } from "@/app/store/jotaiStore";
import { readFileSync } from "fs";
import { Provider } from "jotai";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { I18nModel } from "../i18n/i18n";
import { ContextSection } from "./companion-context";
import {
    ContextFolder,
    ContextTerminal,
    filesContext,
    fullContext,
    server,
    silentContext,
    skill,
    totalContext,
    unsureContext,
    waitingContext,
    withPart,
} from "./companion-context-fixture";
import type { ContextPart, ContextRowKey, ContextView } from "./companion-context-model";
import { ContextModel } from "./companion-context-store";

vi.mock("./companion-open", () => ({ openChangedFile: vi.fn() }));

const Now = 1_760_000_000_000;
const Asked = Now - 4 * 60_000;
const css = readFileSync(`${__dirname}/companion-context.css`, "utf8");

function draw(
    view: ContextView,
    { open = [], prepare }: { open?: ContextRowKey[]; prepare?: (model: ContextModel) => void } = {}
): string {
    const model = ContextModel.make(ContextTerminal, {}, view);
    prepare?.(model);
    return renderToStaticMarkup(
        <Provider store={globalStore}>
            <ContextSection
                target={ContextTerminal}
                companionId="c1"
                rev=""
                name="Hazel"
                folder={ContextFolder}
                fixture={{ model, open, now: Now }}
            />
        </Provider>
    );
}

const row = (html: string, key: ContextRowKey) =>
    html.split(`data-testid="companion-context-row-${key}"`)[1].split("data-testid")[0];
const text = (html: string) =>
    html
        .replace(/<[^>]*>/g, " ")
        .replace(/&#x27;/g, "'")
        .replace(/\s+/g, " ");

afterEach(() => {
    I18nModel.getInstance().setLanguageSetting("en");
});

describe("the block", () => {
    it("is a companion block of the flow, named for the agent, that the keyboard can be put on", () => {
        const html = draw(fullContext(Asked));
        expect(html).toContain('data-flow-id="context"');
        expect(html).toContain('data-testid="companion-context-block"');
        expect(html).toContain('aria-label="Hazel&#x27;s context"');
        expect(html).toContain('tabindex="-1"');
        expect(html).toContain("df-icon-tile");
        expect(html).toContain(">Context<");
        expect(html).toContain("df-block-rows");
    });

    it("stays flat: no bordered, rounded box of its own inside the block", () => {
        // The hairline of the rows, over the restart's question, is the one line it draws.
        const hairline = "border-top: 1px solid color-mix(in srgb, var(--df-line) 60%, transparent);";
        const [before, after, ...more] = css.replace(/\/\*[\s\S]*?\*\//g, "").split(hairline);
        expect(before.split("}").pop()).toContain(".mt-cctx-rows > .mt-cctx-confirm {");
        expect(more).toEqual([]);
        const body = before + after;
        expect(body).not.toMatch(/\bborder(?:-[a-z]+)?:\s*(?!0\b)[^;]*\b\d+px\b/);
        expect(body).not.toMatch(/box-shadow|background:\s*var\(--(?:mt|df)-surface/);
    });

    it("says its words in French too, and nothing in English is left", () => {
        I18nModel.getInstance().setLanguageSetting("fr");
        const html = text(draw(waitingContext(Asked), { open: ["skills"] }));
        expect(html).toContain("Contexte");
        expect(html).toContain("s'éteint au prochain démarrage");
        expect(html).toContain("2 changements attendent le prochain démarrage de Hazel.");
        expect(html).toContain("Faire de la place");
        expect(html).not.toMatch(/companion\.context\.|\bof 4\b|Restart|Make room/);
    });

    it("waits with the dominoes, and says that it could not read rather than showing nothing", () => {
        const model = ContextModel.make(ContextTerminal, {});
        const one = () =>
            renderToStaticMarkup(
                <Provider store={globalStore}>
                    <ContextSection
                        target={ContextTerminal}
                        companionId="c1"
                        rev=""
                        name=""
                        folder=""
                        fixture={{ model }}
                    />
                </Provider>
            );
        expect(one()).toContain('data-testid="companion-context-loading"');
        globalStore.set(model.errorAtom, "no companion");
        expect(one()).toContain('data-testid="companion-context-unavailable"');
    });
});

describe("how full the context is", () => {
    it("is the agent's own figure, the gauge under it in the message field's tones", () => {
        const html = draw(fullContext(Asked));
        expect(html).toContain('data-percent="38"');
        expect(text(html)).toContain("38 % used 62 % left");
        expect(html).toContain('style="width:38%"');
        expect(draw({ ...fullContext(Asked), percent: 75 })).toMatch(/mt-cctx-gauge" data-tone="warning"/);
        expect(draw({ ...fullContext(Asked), percent: 90 })).toMatch(/mt-cctx-gauge" data-tone="danger"/);
        // An empty conversation is a figure, not the absence of one.
        expect(draw({ ...fullContext(Asked), percent: 0 })).toContain('data-percent="0"');
    });

    it("is said as not told, or not told yet, and draws no gauge then", () => {
        const never = draw(filesContext());
        expect(never).toContain("How full it is: not told");
        expect(never).not.toContain("mt-cctx-gauge");
        const yet = draw({ ...totalContext(), percent: undefined });
        expect(yet).toContain("The agent has not said yet how full it is.");
        expect(yet).not.toContain("mt-cctx-gauge");
    });
});

describe("what fills it", () => {
    it("gives each part its share, and the files as part of the conversation", () => {
        const html = draw(fullContext(Asked));
        expect(text(row(html, "conversation"))).toContain("Conversation 17 %");
        expect(text(row(html, "files"))).toContain("Files read 3 in the conversation");
        expect(text(row(html, "instructions"))).toContain("Instructions 2 files 4 %");
        expect(text(row(html, "skills"))).toContain("Skills 3 of 4 3 %");
        expect(text(row(html, "own"))).toContain("The agent itself 9 %");
        expect(row(html, "conversation")).toContain('data-tip="34k tokens"');
        // A part with nothing to list does not fold.
        expect(row(html, "conversation")).not.toContain("<button");
        expect(row(html, "files")).toContain('aria-expanded="false"');
    });

    it("lists the files from the project's folder, and says how many were read before the last summary", () => {
        const html = draw({ ...fullContext(Asked), readsbefore: 4 }, { open: ["files", "instructions"] });
        expect(html).toContain('aria-expanded="true"');
        expect(html).toContain(`data-tip="${ContextFolder}/src/cart/total.ts">src/cart/total.ts<`);
        expect(html).toContain("4 more files were read before the last summary.");
        expect(text(html)).toContain("AGENTS.md 3 %");
    });

    // AC-3: a figure the agent never gave is said as such, on each part and in one sentence.
    it("invents no figure for an agent that gives only its total", () => {
        const html = draw(totalContext(), { open: ["skills", "servers"] });
        for (const key of ["conversation", "files", "instructions", "skills", "servers", "own"] as const) {
            expect(row(html, key), key).toContain('data-value="untold"');
            expect(row(html, key), key).not.toMatch(/mt-cctx-bar/);
        }
        expect(html).toContain("Codex only tells how full its context is");
        expect(html).toContain("Only the skills you name yourself are marked as used.");
        expect(html).not.toContain('data-testid="companion-context-rooms"');
        expect(html).not.toContain("tokens");
    });

    it("offers to ask an agent that tells its rooms on demand, and says when it was asked", () => {
        const unasked = draw(fullContext(0));
        expect(row(unasked, "conversation")).toContain('data-value="unmeasured"');
        expect(text(unasked)).toContain("Claude Code tells the room of each part when it is asked. Ask");
        const asked = draw(fullContext(Asked));
        expect(text(asked)).toContain("Room counted 4 min ago Ask again");
        expect(draw({ ...fullContext(Asked), running: false })).not.toContain("companion-context-rooms");
    });
});

describe("the skills and the servers", () => {
    it("open what they are, mark the used ones, give their room, and have a named switch", () => {
        const html = draw(fullContext(Asked), { open: ["skills"] });
        const review = html.split('data-part="review"')[1].split("</li>")[0];
        expect(review).toContain('data-tip="Open the skill"');
        expect(review).toContain("df-tag");
        expect(review).toContain("2.6k tokens");
        expect(review).toMatch(/role="switch"[^>]*aria-checked="true"|aria-checked="true"[^>]*role="switch"/);
        expect(review).toContain('aria-label="review"');
        const off = html.split('data-part="translation"')[1].split("</li>")[0];
        expect(off).toContain('aria-checked="false"');
        expect(off).toContain("off for this agent");
    });

    it("say how many of a server's tools were used, never how many it has", () => {
        const html = draw(fullContext(Asked), { open: ["servers"] });
        expect(html).toContain("3 tools used");
        expect(html).toContain("no tool used yet");
        expect(html).toContain('data-tip="See its tools"');
        expect(html).toContain("Servers of your online Claude Code account show here once the agent uses them.");
    });

    it("say why one has no switch, or is still on after it was turned off", () => {
        const plugin = draw(withPart(fullContext(Asked), "review", { noswitch: "plugin", plugin: "code-tools" }), {
            open: ["skills"],
        });
        const review = plugin.split('data-part="review"')[1].split("</li>")[0];
        expect(review).toContain("From the code-tools plugin: Claude Code has no way to turn this one skill off");
        expect(review).not.toContain('role="switch"');
        const kept = draw(
            withPart(fullContext(Asked), "browser", {
                wantoff: true,
                kepton: "raw",
                keptontext: { code: "integration.reason.offmanaged" },
            }),
            { open: ["servers"] }
        );
        expect(kept).toContain("Still on: your organization&#x27;s settings keep it on");
    });

    it("say what cannot be told of one, and what else would go off with another, with no switch for them", () => {
        const html = draw(unsureContext(Asked), { open: ["skills", "servers"] });
        const part = (name: string) => html.split(`data-part="${name}"`)[1].split("</li>")[0];
        expect(part("demo-database")).toContain(
            "May run or not: MoltenTerm cannot tell whether Claude Code applies this project&#x27;s settings"
        );
        expect(part("review")).toContain("Claude Code");
        for (const name of ["demo-database", "review"]) {
            expect(part(name)).not.toContain('role="switch"');
            expect(part(name)).not.toContain("companion.context");
        }
        expect(part("calendar")).toContain('role="switch"');
    });

    it("have no switch at all, with the reason once, for an agent that cannot start without one", () => {
        const html = draw(filesContext(), { open: ["skills", "servers"] });
        expect(html).not.toContain('role="switch"');
        expect(html.match(/has no way to start without one of its skills or servers/g)).toHaveLength(1);
        const outside = draw({ ...fullContext(Asked), noswitch: "launcher" }, { open: ["skills"] });
        expect(outside).toContain("MoltenTerm did not start this agent itself");
        expect(outside).not.toContain('role="switch"');
    });

    it("show the first ones of a long list, and the others on demand", () => {
        const many = Array.from({ length: 14 }, (_, i): ContextPart => skill(`skill-${i}`));
        const html = draw({ ...fullContext(Asked), skills: many }, { open: ["skills"] });
        expect(html.match(/data-testid="companion-context-skill"/g)).toHaveLength(8);
        expect(html).toContain("Show all · 6 more");
    });

    // A name comes from a file of the project: it is shown as text, whatever it holds.
    it("show a hostile name as text", () => {
        const name = '"><img src=x onerror=alert(1)>';
        const html = draw({ ...fullContext(Asked), servers: [server(name, ["<b>tool</b>"])] }, { open: ["servers"] });
        expect(html).not.toContain("<img");
        expect(html).toContain("&lt;img");
    });
});

describe("a change that waits for the next start (AC-5)", () => {
    it("is said on the part and once under the list, with the restart and the undo", () => {
        const html = draw(waitingContext(Asked), { open: ["skills"] });
        expect(html).toContain("goes off at the next start");
        expect(html).toContain("comes on at the next start");
        expect(html).toContain("2 changes wait for Hazel&#x27;s next start.");
        expect(html).toContain('data-testid="companion-context-restart"');
        expect(html).toContain('data-testid="companion-context-undo"');
        expect(draw(fullContext(Asked))).not.toContain("companion-context-waiting");
    });

    it("offers only the undo for an agent that has stopped: its next start applies it", () => {
        const html = draw({ ...waitingContext(Asked), running: false });
        expect(html).not.toContain('data-testid="companion-context-restart"');
        expect(html).toContain('data-testid="companion-context-undo"');
    });

    it("asks wavesrv's own question before a restart that would stop something", () => {
        const html = draw(waitingContext(Asked), {
            prepare: (model) =>
                globalStore.set(model.questionAtom, {
                    text: "The services left running (2) will stop with it.",
                    what: "restart",
                    go: () => Promise.resolve(),
                }),
        });
        expect(html).toMatch(/role="alertdialog" aria-label="The services left running/);
        expect(html).toContain("Restart anyway");
        expect(html).not.toContain('data-testid="companion-context-restart"');
    });

    it("keeps the answers under the question at every width, each lost option whole, and the hairline above the row", () => {
        const loses = "The restart does not repeat --disallowedTools or --permission-mode: Hazel may then do more.";
        const html = draw(waitingContext(Asked), {
            prepare: (model) =>
                globalStore.set(model.questionAtom, { text: loses, what: "restart", go: () => Promise.resolve() }),
        });
        const [head, body] = html.split('data-testid="companion-context-question"');
        expect(head.split("<").pop() + body.split(">")[0]).toContain('data-layout="stack"');
        const [question, answers] = body.split('<div class="df-confirm-actions" data-align="start">');
        expect(text(question)).toContain("--permission-mode: ");
        expect(question.match(/data-option-name/g)).toHaveLength(2);
        expect(answers).toContain('data-testid="companion-context-question-yes"');
        expect(css).toMatch(/\.mt-cctx-rows > \.mt-cctx-confirm \{[^}]*border-top: 1px solid/);
    });
});

describe("making room (AC-6)", () => {
    it("offers to summarise and to start over, and asks only before it empties the conversation", () => {
        const html = draw(fullContext(Asked));
        expect(html).toContain('data-testid="companion-context-compact"');
        expect(html).toContain('data-testid="companion-context-clear"');
        expect(html).not.toContain("companion-context-clear-ask-yes");
        const asking = draw(fullContext(Asked), {
            prepare: (model) => globalStore.set(model.clearingAtom, true),
        });
        expect(asking).toContain('role="alertdialog"');
        expect(asking).toContain('data-layout="row"');
        expect(asking).toContain("Empty the conversation? You can resume it later from the history.");
        expect(asking).toContain('data-testid="companion-context-clear-ask-yes"');
        expect(asking).toContain('data-testid="companion-context-clear-ask-no"');
        expect(asking).not.toContain('data-testid="companion-context-clear"');
    });

    it("shows the dominoes while the agent summarises, and no other action can start then", () => {
        const html = draw(fullContext(Asked), { prepare: (model) => globalStore.set(model.busyAtom, "compact") });
        expect(html).toContain("Hazel summarises the conversation…");
        expect(html).not.toContain('data-testid="companion-context-compact"');
        const clear = html.split('data-testid="companion-context-clear"')[0].split("<button").pop();
        expect(clear + html.split('data-testid="companion-context-clear"')[1].split(">")[0]).toContain("disabled");
    });

    it("is not offered, with the reason, for an agent without a command for it, and not at all once it stopped", () => {
        const html = draw(silentContext());
        expect(html).toContain(
            "MoltenTerm knows no command of Gemini CLI that summarises or empties the conversation."
        );
        expect(html).not.toContain("companion-context-compact");
        expect(draw({ ...fullContext(Asked), running: false })).not.toContain("companion-context-compact");
    });

    it("says what came of the last action", () => {
        const html = draw(fullContext(Asked), {
            prepare: (model) => globalStore.set(model.noteAtom, { tone: "success", key: "restarted" }),
        });
        expect(html).toContain("Hazel restarted and resumed the conversation.");
        expect(html).toMatch(/role="status"/);
    });
});
