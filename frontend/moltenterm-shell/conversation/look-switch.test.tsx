// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// What the terminal's header draws for the look (FR-CONV-001, #3068, AC-1, AC-3, AC-5): a two-position switch, drawn only
// for an agent whose session is read, the same in both looks, with the Conversation segment unavailable (and told why) for
// a remote terminal, icons only when the header is narrow. The tests run in a plain Node environment.

import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { I18nModel } from "../i18n/i18n";
import { focusLook } from "./look-focus";
import { HiddenLook, LookState } from "./look-model";
import { chooseOnSwitch, LookSwitchView, watchHeaderWidth } from "./look-switch";

vi.mock("@/app/store/global", () => ({ getBlockMetaKeyAtom: vi.fn(), getSettingsKeyAtom: vi.fn() }));
vi.mock("@/app/store/wos", () => ({ makeORef: (type: string, id: string) => `${type}:${id}` }));
vi.mock("@/app/store/wps", () => ({ waveEventSubscribeSingle: vi.fn() }));
vi.mock("@/app/store/wshclientapi", () => ({ RpcApi: { SetMetaCommand: vi.fn() } }));
vi.mock("@/app/store/wshrpcutil", () => ({ TabRpcClient: { wshRpcCall: vi.fn() } }));
vi.mock("../agent-state-store", () => ({ AgentStates: { getInstance: () => ({ blockAtom: () => null }) } }));
vi.mock("./look-keys", () => ({ conversationToggleKeys: () => "⇧⌘Y" }));
vi.mock("./look-focus", () => ({ focusLook: vi.fn() }));

afterEach(async () => {
    I18nModel.getInstance().setLanguageSetting("en");
    await I18nModel.getInstance().whenReady();
});

const shown = (extra: Partial<LookState> = {}): LookState => ({
    shown: true,
    wanted: "terminal",
    displayed: "terminal",
    conversationEnabled: true,
    banner: null,
    reason: null,
    ...extra,
});

const draw = (state: LookState, iconsOnly = false) =>
    renderToStaticMarkup(<LookSwitchView state={state} onChoose={() => {}} iconsOnly={iconsOnly} />);

describe("the switch", () => {
    it("draws nothing for a terminal that has none", () => {
        expect(draw(HiddenLook)).toBe("");
    });

    it("is a group of two choices, Terminal and Conversation, in this order, with the one in front chosen", () => {
        const html = draw(shown());
        expect(html).toContain('data-testid="look-switch"');
        expect(html).toContain('aria-label="Show this terminal as"');
        expect(html.indexOf('data-testid="look-terminal"')).toBeGreaterThan(-1);
        expect(html.indexOf('data-testid="look-terminal"')).toBeLessThan(
            html.indexOf('data-testid="look-conversation"')
        );
        expect(html.match(/role="radio"/g)).toHaveLength(2);
        expect(html).toMatch(/aria-checked="true"[^>]*data-testid="look-terminal"/);
        expect(html).toMatch(/aria-checked="false"[^>]*data-testid="look-conversation"/);
        expect(html).toContain("Terminal");
        expect(html).toContain("Conversation");
    });

    it("chooses the one in front, not the one wanted, while the conversation cannot show", () => {
        const html = draw(shown({ wanted: "conversation", displayed: "terminal" }));
        expect(html).toMatch(/aria-checked="true"[^>]*data-testid="look-terminal"/);
    });

    it("chooses the conversation when it is in front", () => {
        const html = draw(shown({ wanted: "conversation", displayed: "conversation" }));
        expect(html).toMatch(/aria-checked="true"[^>]*data-testid="look-conversation"/);
        expect(html).toMatch(/aria-checked="false"[^>]*data-testid="look-terminal"/);
    });

    it("names the shortcut in the tips of its two segments", () => {
        const html = draw(shown());
        expect(html).toContain('data-tip="Show the terminal (⇧⌘Y)"');
        expect(html).toContain('data-tip="Show the conversation (⇧⌘Y)"');
    });

    it("keeps its icons only when the header is narrow, and gives each its name", () => {
        const html = draw(shown(), true);
        expect(html).toContain('data-compact="always"');
        expect(html).toContain('aria-label="Terminal"');
        expect(html).toContain('aria-label="Conversation"');
        expect(draw(shown())).not.toContain("data-compact");
    });

    it("says why the conversation cannot be chosen for a remote terminal, and does not let it be", () => {
        const why = "The conversation view is not available for a remote terminal.";
        const html = draw(
            shown({
                conversationEnabled: false,
                reason: { message: why, messagetext: { code: "conversation.remote" }, choose: false, retry: false },
            })
        );
        expect(html).toMatch(/<button[^>]*disabled=""[^>]*data-testid="look-conversation"/);
        expect(html).toContain(`data-tip="${why}"`);
        expect(html).not.toMatch(/<button[^>]*disabled=""[^>]*data-testid="look-terminal"/);
    });

    it("keeps the conversation choosable while the session is not found, so that the choice is kept", () => {
        const html = draw(
            shown({
                wanted: "conversation",
                reason: { message: "MoltenTerm has not found this agent's session yet.", choose: true, retry: true },
            })
        );
        expect(html).not.toMatch(/<button[^>]*disabled=""/);
    });

    it("speaks French", async () => {
        I18nModel.getInstance().setLanguageSetting("fr");
        await I18nModel.getInstance().whenReady();
        const html = draw(shown());
        expect(html).toContain('aria-label="Afficher ce terminal en"');
        expect(html).toContain('data-tip="Afficher la conversation (⇧⌘Y)"');
    });
});

describe("where the keyboard goes when a look is chosen", () => {
    it("follows the choice made with the pointer", () => {
        const choose = vi.fn();
        chooseOnSwitch("b1", "conversation", false, { choose });
        expect(choose).toHaveBeenCalledWith("b1", "conversation");
        expect(focusLook).toHaveBeenCalledWith("b1", "conversation");
    });

    it("stays on the switch for a choice made with its arrows, which would otherwise throw it into the conversation", () => {
        vi.mocked(focusLook).mockClear();
        const choose = vi.fn();
        chooseOnSwitch("b1", "conversation", true, { choose });
        chooseOnSwitch("b1", "terminal", true, { choose });
        expect(choose).toHaveBeenCalledTimes(2);
        expect(focusLook).not.toHaveBeenCalled();
    });
});

// The header's width is read only while the switch is drawn: with the setting off, no terminal's header is observed.
describe("the watch of the header's width", () => {
    const header = { clientWidth: 300 } as unknown as Element;
    const anchor = { closest: () => header } as unknown as Element;
    const fakeObserver = () => {
        const log = { made: 0, observed: [] as unknown[], disconnected: 0, resize: null as () => void };
        const make = (onResize: () => void) => {
            log.made++;
            log.resize = onResize;
            return {
                observe: (el: unknown) => log.observed.push(el),
                disconnect: () => {
                    log.disconnected++;
                },
            };
        };
        return { log, make };
    };

    afterEach(() => {
        vi.unstubAllGlobals();
    });

    it("observes nothing while the switch is not drawn", () => {
        vi.stubGlobal("getComputedStyle", () => ({ paddingLeft: "0", paddingRight: "0" }));
        const { log, make } = fakeObserver();
        const seen: boolean[] = [];
        const stop = watchHeaderWidth(anchor, 460, false, (narrow) => seen.push(narrow), make);
        expect(log.made).toBe(0);
        expect(seen).toEqual([]);
        stop();
    });

    it("measures the header, follows its width and lets go of it", () => {
        let padding = "0";
        vi.stubGlobal("getComputedStyle", () => ({ paddingLeft: padding, paddingRight: "0" }));
        const { log, make } = fakeObserver();
        const seen: boolean[] = [];
        const stop = watchHeaderWidth(anchor, 260, true, (narrow) => seen.push(narrow), make);
        expect(log.observed).toEqual([header]);
        expect(seen).toEqual([false]);
        padding = "60px";
        log.resize();
        expect(seen).toEqual([false, true]);
        stop();
        expect(log.disconnected).toBe(1);
    });
});
