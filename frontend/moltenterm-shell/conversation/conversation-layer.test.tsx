// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// What a terminal draws over itself for its look (FR-CONV-001, #3068): the conversation only while it is in front, the
// host (which holds the lease on the session) only while its panel is on screen, a line that says why when the
// conversation cannot show, and a stage that never takes the terminal's size away. The tests run in a plain Node
// environment; the host is a stand-in that says it was mounted.

import { readFileSync } from "node:fs";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { I18nModel } from "../i18n/i18n";
import { ConversationLayerView, dismissLook, TermStageView } from "./conversation-layer";
import { LookReason } from "./look-model";
import { Pour } from "./look-pour";

vi.mock("@/app/store/global", () => ({
    getBlockMetaKeyAtom: vi.fn(),
    getSettingsKeyAtom: vi.fn(),
    getBlockComponentModel: vi.fn(),
}));
vi.mock("@/app/store/wos", () => ({ makeORef: (type: string, id: string) => `${type}:${id}` }));
vi.mock("@/app/store/wps", () => ({ waveEventSubscribeSingle: vi.fn() }));
vi.mock("@/app/store/wshclientapi", () => ({ RpcApi: { SetMetaCommand: vi.fn() } }));
vi.mock("@/app/store/wshrpcutil", () => ({ TabRpcClient: { wshRpcCall: vi.fn() } }));
vi.mock("../agent-state-store", () => ({ AgentStates: { getInstance: () => ({ blockAtom: () => null }) } }));
vi.mock("../companion/companion-open", () => ({ findCompanionBlock: vi.fn(), toggleCompanion: vi.fn() }));
vi.mock("../view360/offcarpet-model", () => ({ panelActivityAtom: vi.fn() }));
vi.mock("../tab-activity-model", () => ({ isShowing: vi.fn() }));
vi.mock("../lazy/component-lazy", () => ({
    onDemandComponent: () =>
        function HostStandIn({ blockId }: { blockId: string }) {
            return <div data-testid="conversation-host" data-block={blockId} />;
        },
}));

afterEach(async () => {
    I18nModel.getInstance().setLanguageSetting("en");
    await I18nModel.getInstance().whenReady();
});

const noReason: LookReason = null;
const searching: LookReason = {
    message: "MoltenTerm has not found this agent's session yet.",
    messagetext: { code: "conversation.searching" },
    choose: true,
    retry: true,
};

function draw(extra: Partial<React.ComponentProps<typeof ConversationLayerView>> = {}) {
    return renderToStaticMarkup(
        <ConversationLayerView
            displayed="terminal"
            showing={true}
            blockId="b1"
            banner={noReason}
            onRefuse={() => {}}
            onChoose={() => {}}
            onRetry={() => {}}
            onDismiss={() => {}}
            {...extra}
        />
    );
}

describe("what is over the terminal", () => {
    it("is nothing while the terminal is in front", () => {
        expect(draw()).toBe("");
    });

    it("is the conversation while it is in front and its panel is on screen", () => {
        const html = draw({ displayed: "conversation" });
        expect(html).toContain('data-testid="conversation-layer"');
        expect(html).toContain('data-testid="conversation-host"');
        expect(html).toContain('data-block="b1"');
    });

    it("keeps the layer but mounts no host, so no lease, while its panel is not on screen", () => {
        const html = draw({ displayed: "conversation", showing: false });
        expect(html).toContain('data-testid="conversation-layer"');
        expect(html).not.toContain("conversation-host");
    });

    it("holds the keyboard for the conversation, which is where the focus goes, not for the terminal under it", () => {
        const html = draw({ displayed: "conversation" });
        expect(html).toContain("data-conv-focus");
        expect(html).toContain('tabindex="-1"');
    });
});

describe("the line that says why the terminal is shown", () => {
    it("tells the reason in words, with the way out the companion gives", () => {
        const html = draw({ banner: searching });
        expect(html).toContain('data-testid="look-banner"');
        expect(html).toContain("The terminal is shown instead.");
        expect(html).toContain("MoltenTerm has not found this agent&#x27;s session yet.");
        expect(html).toContain('data-testid="look-choose"');
        expect(html).toContain("Choose the session");
        expect(html).toContain('data-testid="look-retry"');
        expect(html).not.toContain("conversation-host");
    });

    it("can be closed, by a control that has a name, whatever the way out it offers", () => {
        for (const reason of [
            searching,
            { message: "x", messagetext: { code: "conversation.remote" }, choose: false, retry: false },
        ]) {
            const html = draw({ banner: reason });
            expect(html).toMatch(/<button[^>]*aria-label="Close this message"[^>]*data-testid="look-dismiss"/);
        }
    });

    it("closes the line, and gives the keyboard back to the terminal only to a developer who closed it with the keyboard", () => {
        const store = { dismissBanner: vi.fn() };
        const giveBack = vi.fn();
        const inLine = { closest: (selector: string) => (selector === ".mt-look-banner" ? {} : null) };
        const elsewhere = { closest: () => null };
        dismissLook("b1", store, elsewhere as unknown as Element, giveBack);
        dismissLook("b1", store, null, giveBack);
        expect(store.dismissBanner).toHaveBeenCalledTimes(2);
        expect(giveBack).not.toHaveBeenCalled();
        dismissLook("b1", store, inLine as unknown as Element, giveBack);
        expect(store.dismissBanner).toHaveBeenCalledTimes(3);
        expect(giveBack).toHaveBeenCalledWith("b1");
    });

    it("offers no way out that does not exist: none to choose for a remote terminal, none to retry", () => {
        const html = draw({
            banner: {
                message: "The conversation view is not available for a remote terminal.",
                messagetext: { code: "conversation.remote" },
                choose: false,
                retry: false,
            },
        });
        expect(html).toContain("The conversation view is not available for a remote terminal.");
        expect(html).not.toContain("look-choose");
        expect(html).not.toContain("look-retry");
    });

    it("draws no conversation under it: the terminal is in front, never an empty conversation", () => {
        const html = draw({ banner: searching, displayed: "terminal" });
        expect(html).not.toContain("conversation-layer");
        expect(html).not.toContain("conversation-host");
    });

    it("speaks French", async () => {
        I18nModel.getInstance().setLanguageSetting("fr");
        await I18nModel.getInstance().whenReady();
        const html = draw({ banner: searching });
        expect(html).toContain("Le terminal reste affiché.");
        expect(html).toContain("Choisir la session");
        expect(html).toContain("Réessayer");
        expect(html).toContain('aria-label="Fermer ce message"');
    });
});

// The terminal's size is what the shell hears: a stage that hid it with display: none, or gave it no room, would send the
// shell a size of zero when the conversation comes in front.
describe("the stage the terminal and the conversation share", () => {
    const css = readFileSync(new URL("./look.css", import.meta.url), "utf8");
    const rule = (selector: string) => {
        const start = css.indexOf(selector);
        expect(start, selector).toBeGreaterThan(-1);
        return css.slice(start, css.indexOf("}", start));
    };

    it("hides the covered terminal with visibility, never with display none or a size of zero", () => {
        const covered = rule(".term-stage > .term-connectelem[data-covered]");
        expect(covered).toContain("visibility: hidden");
        expect(covered).not.toMatch(/display\s*:\s*none/);
        expect(covered).not.toMatch(/(width|height|max-width|max-height)\s*:\s*0/);
        expect(css).not.toMatch(/term-connectelem[^{]*\{[^}]*display\s*:\s*none/);
    });

    it("stops the covered terminal drawing, without hiding it from the feed: its box stays and nothing pauses the shell", () => {
        const covered = rule(".term-stage > .term-connectelem[data-covered]");
        expect(covered).toContain("content-visibility: hidden");
        expect(covered).not.toMatch(/contain-intrinsic|pointer-events|position\s*:|overflow/);
        // The pause is a style of the element: no code in the look reaches the terminal's feed.
        for (const file of ["look-store.ts", "look-switch.tsx", "conversation-layer.tsx", "look-focus.ts"]) {
            const source = readFileSync(new URL(`./${file}`, import.meta.url), "utf8");
            expect(source, file).not.toMatch(/TermFeed|termwrap|handleNewFileData|setFeedPaused/);
        }
    });

    it("lays the conversation over the terminal's own box, taking no room of its own", () => {
        const layer = rule(".mt-conv-layer");
        expect(layer).toContain("position: absolute");
        expect(layer).toContain("inset: 0");
        const banner = rule(".mt-look-banner {");
        expect(banner).toContain("position: absolute");
    });
});

// What the terminal's view draws for the cover, rendered: the terminal's element is the one element in both looks, and the
// conversation covering it changes only what hides it and takes the keys from it. That its box then keeps its size is what
// the preview server measures (frontend/preview, scene terminal-look), since a box has no size without a browser.
describe("the stage the terminal's view draws", () => {
    const terminalElement = (html: string) => html.match(/<div class="term-connectelem[^>]*>/g) ?? [];
    const stage = (covered: boolean) =>
        renderToStaticMarkup(
            <TermStageView covered={covered} terminal={<span data-testid="xterm-host" />}>
                {covered ? <div data-testid="conversation-layer" /> : null}
            </TermStageView>
        );

    it("keeps the terminal's element, with its content, in both looks", () => {
        for (const covered of [false, true]) {
            const html = stage(covered);
            expect(terminalElement(html), String(covered)).toHaveLength(1);
            expect(html).toContain('data-testid="xterm-host"');
        }
    });

    it("hides the covered terminal by an attribute of the stylesheet's and makes it inert, and does nothing else to it", () => {
        const front = terminalElement(stage(false))[0];
        const covered = terminalElement(stage(true))[0];
        expect(front).not.toContain("data-covered");
        expect(front).not.toContain("inert");
        expect(covered).toContain('data-covered=""');
        expect(covered).toContain('inert=""');
        // Nothing else differs: no inline style, no hidden attribute, no class that could change its box.
        const plain = (tag: string) => tag.replace(' data-covered=""', "").replace(' inert=""', "");
        expect(plain(covered)).toBe(plain(front));
        expect(covered).not.toMatch(/style=|hidden|display/);
    });

    it("lays the conversation in the same stage, after the terminal, and nothing in the uncovered one", () => {
        const html = stage(true);
        expect(html.startsWith('<div class="term-stage">')).toBe(true);
        expect(html.indexOf("term-connectelem")).toBeLessThan(html.indexOf("conversation-layer"));
        expect(stage(false)).not.toContain("conversation-layer");
    });
});

// The agent's live screen (FR-CONV-011, #3221): the covered terminal itself shows in the conversation, with its keys.
describe("the stage while the agent's live screen shows", () => {
    const stage = (covered: boolean, live: boolean, pour: Pour = null) =>
        renderToStaticMarkup(<TermStageView covered={covered} live={live} pour={pour} />);

    it("neither hides the terminal nor takes its keys, and gives it no style of its own", () => {
        expect(stage(true, true)).toBe(
            '<div class="term-stage" data-live=""><div class="term-connectelem"></div></div>'
        );
    });

    it("is the stage it always was with the terminal in front, or while a change of look pours", () => {
        expect(stage(false, true)).toBe(stage(false, false));
        const pour: Pour = { id: 1, to: "conversation", poured: true };
        expect(stage(true, true, pour)).toBe(stage(true, false, pour));
    });

    it("moves and cuts the terminal, and never changes its size", () => {
        const css = readFileSync(new URL("./look.css", import.meta.url), "utf8");
        const start = css.indexOf(".term-stage[data-live] > .term-connectelem {");
        expect(start).toBeGreaterThan(-1);
        const names = css
            .slice(css.indexOf("{", start) + 1, css.indexOf("}", start))
            .split(";")
            .map((line) => line.split(":")[0].trim())
            .filter((name) => name !== "");
        expect(names).toEqual(["position", "z-index", "transform", "clip-path"]);
    });
});

// While a change of look pours (FR-CONV-008, #3171, AC-3) both views are drawn, and only the one asked for takes keys and clicks.
describe("the stage while a change of look pours", () => {
    const stage = (covered: boolean, pour: Pour) =>
        renderToStaticMarkup(
            <TermStageView
                covered={covered}
                pour={pour}
                ground={<i data-testid="ground" />}
                canvas={<canvas data-testid="look-pour" />}
            />
        );
    const pour = (to: Pour["to"], poured = false): Pour => ({ id: 1, to, poured });
    const terminal = (html: string) => html.match(/<div class="term-connectelem[^>]*>/)[0];

    it("draws the terminal that leaves, on its ground, but takes its keys at once", () => {
        const html = stage(true, pour("conversation"));
        expect(terminal(html)).toContain('inert=""');
        expect(terminal(html)).toContain("data-pour-leaving");
        expect(terminal(html)).not.toContain("data-covered");
        expect(html.indexOf('data-testid="ground"')).toBeLessThan(html.indexOf("term-connectelem"));
    });

    it("hides the terminal once the lava has poured, while the steam goes", () => {
        const html = stage(true, pour("conversation", true));
        expect(terminal(html)).toContain("data-covered");
        expect(terminal(html)).not.toContain("data-pour-leaving");
        expect(html).not.toContain('data-testid="ground"');
        expect(html).toContain('data-testid="look-pour"');
    });

    it("gives the terminal that comes its keys at once", () => {
        const html = stage(false, pour("terminal"));
        expect(terminal(html)).toBe('<div class="term-connectelem">');
    });

    it("draws the conversation that leaves, inert, over it", () => {
        const html = draw({ displayed: "terminal", leaving: true });
        expect(html).toMatch(/class="mt-conv-layer"[^>]*inert=""[^>]*data-pour-leaving/);
        expect(html).toContain('data-testid="conversation-host"');
        expect(draw({ displayed: "conversation" })).not.toMatch(/inert|data-pour-leaving/);
    });

    it("holds no canvas and no ground when nothing pours", () => {
        expect(stage(true, null)).not.toMatch(/look-pour|ground/);
        expect(stage(false, null)).not.toMatch(/look-pour|ground/);
    });

    it("lets every click through the canvas and what leaves", () => {
        const css = readFileSync(new URL("./look-pour.css", import.meta.url), "utf8");
        for (const selector of [".term-stage > [data-pour-leaving] {", ".mt-pour-canvas {"]) {
            const start = css.indexOf(selector);
            expect(start, selector).toBeGreaterThan(-1);
            expect(css.slice(start, css.indexOf("}", start))).toContain("pointer-events: none");
        }
    });
});

describe("the line over the terminal", () => {
    it("leaves the keyboard where it is on a click, which the preview server proves in a browser", () => {
        const source = readFileSync(new URL("./look-banner.tsx", import.meta.url), "utf8");
        expect(source).toMatch(/className="mt-look-banner-actions" onMouseDown=\{\(e\) => e\.preventDefault\(\)\}/);
    });
});

describe("the terminal's view", () => {
    const termSource = readFileSync(new URL("../../app/view/term/term.tsx", import.meta.url), "utf8");

    it("hands the cover to the stage with the look in front", () => {
        expect(termSource).toContain("<TermStage ");
        expect(termSource).toContain("covered={conversationInFront}");
    });

    // The find bar is the terminal's, and the conversation hides what it searches: it closes with the cover and does not
    // open under it. These are text tests: the window's key handler and the view need a browser to run.
    it("closes its find bar when the conversation comes in front, and the window opens none under it", () => {
        const effect = termSource.indexOf(
            "if (conversationInFront) {\n            globalStore.set(searchProps.isOpen, false);"
        );
        expect(effect).toBeGreaterThan(-1);
        const keymodel = readFileSync(new URL("../../app/store/keymodel.ts", import.meta.url), "utf8");
        const activate = keymodel.indexOf("if (conversationInFront(getFocusedBlockInStaticTab())) {");
        expect(activate).toBeGreaterThan(-1);
        expect(keymodel.slice(activate, activate + 120)).toContain("return false;");
    });

    it("keeps the terminal's own menu, which has Paste, away from the conversation", () => {
        const handler = termSource.indexOf("const handleContextMenu");
        const body = termSource.slice(handler, termSource.indexOf("[model, conversationInFront]", handler));
        expect(handler).toBeGreaterThan(-1);
        // Where the agent's live screen shows, the click is on the terminal itself (#3221).
        const leaves = body.indexOf("if (conversationInFront && !connectElemRef.current?.contains(e.target as Node))");
        expect(leaves).toBeGreaterThan(-1);
        expect(leaves).toBeLessThan(body.indexOf("e.preventDefault()"));
        expect(leaves).toBeLessThan(body.indexOf("showContextMenu"));
    });
});
