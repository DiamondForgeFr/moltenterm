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
import { ConversationLayerView } from "./conversation-layer";
import { LookReason } from "./look-model";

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

describe("the terminal's view", () => {
    const termSource = readFileSync(new URL("../../app/view/term/term.tsx", import.meta.url), "utf8");

    it("covers the terminal with the conversation without unmounting it, and makes it inert while covered", () => {
        expect(termSource).toContain('className="term-stage"');
        expect(termSource).toContain("data-covered={conversationInFront");
        expect(termSource).toContain("inert={conversationInFront}");
        expect(termSource).toContain("<ConversationLayer blockId={blockId} />");
        // The terminal's element is rendered in both looks: it is never behind a condition.
        const element = termSource.indexOf('className="term-connectelem"');
        const before = termSource.slice(Math.max(0, element - 400), element);
        expect(before).not.toMatch(/conversationInFront\s*[?&]/);
    });

    it("keeps the terminal's own menu, which has Paste, away from the conversation", () => {
        const handler = termSource.indexOf("const handleContextMenu");
        const body = termSource.slice(handler, termSource.indexOf("[model, conversationInFront]", handler));
        expect(handler).toBeGreaterThan(-1);
        expect(body.indexOf("if (conversationInFront)")).toBeGreaterThan(-1);
        expect(body.indexOf("if (conversationInFront)")).toBeLessThan(body.indexOf("e.preventDefault()"));
        expect(body.indexOf("if (conversationInFront)")).toBeLessThan(body.indexOf("showContextMenu"));
    });
});
