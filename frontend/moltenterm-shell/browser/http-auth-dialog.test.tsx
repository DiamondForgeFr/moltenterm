// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

import { globalStore } from "@/app/store/jotaiStore";
import { atom, Provider } from "jotai";
import { readFileSync } from "node:fs";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import en from "../i18n/locales/en.json";
import fr from "../i18n/locales/fr.json";

const Api = vi.hoisted(() => ({ moltentermHttpAuthAnswer: vi.fn() }));
vi.mock("@/app/store/global", () => ({ getApi: () => Api }));

import { AnswerGuardMs, type AgentTab, type BrowserAgentModel } from "./browser-agent";
import { HttpAuthAsk, httpAuthFocusTarget, httpAuthView, MaxCredentialLength } from "./http-auth";
import { HttpAuthDialog, makeAnswerer, onDialogKey, waitingAgentName } from "./http-auth-dialog";
import { HttpAuthModel, SignInWaitingAtom } from "./http-auth-store";

const Password = "pw-2726-☃-secret";

const Ask: HttpAuthAsk = {
    requestid: "r1",
    host: "intranet.exemple.dev",
    proxy: false,
    scheme: "https",
    site: "",
    refused: false,
    left: 3,
    user: "",
};

function agentsOf(tabs: Record<string, Partial<AgentTab>>): BrowserAgentModel {
    return { tabsAtom: atom(tabs) } as unknown as BrowserAgentModel;
}

function render(model: HttpAuthModel, tabId = "tab-a", opts: { agents?: BrowserAgentModel; focused?: boolean } = {}) {
    return renderToStaticMarkup(
        <Provider store={globalStore}>
            <HttpAuthDialog
                httpAuth={model}
                agents={opts.agents ?? agentsOf({})}
                tabId={tabId}
                focused={opts.focused ?? false}
            />
        </Provider>
    );
}

function modelWith(ask: HttpAuthAsk, tabId = "tab-a"): HttpAuthModel {
    const model = new HttpAuthModel("block-1");
    model.add(tabId, ask);
    return model;
}

beforeEach(() => {
    Api.moltentermHttpAuthAnswer.mockClear();
    globalStore.set(SignInWaitingAtom, {});
});

describe("the HTTP sign-in dialog (#2726)", () => {
    it("shows nothing for a tab without a question", () => {
        expect(render(modelWith(Ask, "tab-a"), "tab-b")).toBe("");
        expect(render(new HttpAuthModel())).toBe("");
    });

    it("names an https host, asks for the two fields and warns of nothing", () => {
        const html = render(modelWith(Ask));
        expect(html).toContain('role="dialog"');
        expect(html).toContain('aria-modal="false"');
        expect(html).toContain('aria-label="Sign-in requested by intranet.exemple.dev"');
        expect(html).toContain("Sign in");
        expect(html).toContain("https://");
        expect(html).toContain("intranet.exemple.dev");
        expect(html).toContain("asks for a user name and a password.");
        expect(html).toContain("User name");
        expect(html).toMatch(/<input[^>]*type="password"/);
        expect(html).toContain("Password");
        expect(html).toContain("Cancel");
        expect(html).not.toContain("http-auth-insecure");
        expect(html).not.toContain("http-auth-refused");
        expect(html).not.toContain("http-auth-proxy-note");
        expect(html).not.toContain("http-auth-agent-waiting");
    });

    it("leaves out the server's own text: the dialog has no realm", () => {
        const html = render(modelWith({ ...Ask, realm: "Enter your bank password" } as HttpAuthAsk));
        expect(html).not.toContain("bank");
        expect(html).not.toContain("The site says");
    });

    it("warns that a plain http server reads the credentials on the network", () => {
        const html = render(modelWith({ ...Ask, scheme: "http", host: "recette.exemple.dev:8080" }));
        expect(html).toContain("http://");
        expect(html).toContain("recette.exemple.dev:8080");
        expect(html).toContain('data-testid="http-auth-insecure"');
        expect(html).toContain("Unencrypted connection");
    });

    it("keeps the user name of a refused try, says how many tries are left, and asks for the password", () => {
        const html = render(modelWith({ ...Ask, refused: true, left: 2, user: "camille.martin" }));
        expect(html).toContain('data-testid="http-auth-refused"');
        expect(html).toContain("Credentials refused. 2 more tries before the request is cancelled.");
        expect(html).toMatch(
            /<input[^>]*data-testid="http-auth-user"[^>]*value="camille.martin"|value="camille.martin"[^>]*data-testid="http-auth-user"/
        );
        const last = render(modelWith({ ...Ask, refused: true, left: 1, user: "camille.martin" }));
        expect(last).toContain("Credentials refused. One more try before the request is cancelled.");
    });

    it("names the proxy, says the credentials go to it, and never warns about the clear connection", () => {
        const html = render(
            modelWith({ ...Ask, proxy: true, host: "proxy.exemple.dev:3128", scheme: "http", site: "docs.exemple.dev" })
        );
        expect(html).toContain("Sign in to the proxy");
        expect(html).toContain("The proxy");
        expect(html).toContain("proxy.exemple.dev:3128");
        expect(html).toContain('data-testid="http-auth-proxy-note"');
        expect(html).toContain("These credentials go to your network&#x27;s proxy, not to");
        expect(html).toContain("docs.exemple.dev");
        expect(html).not.toContain("http-auth-insecure");
        const bare = render(modelWith({ ...Ask, proxy: true, host: "proxy.exemple.dev:3128", site: "" }));
        expect(bare).toContain("These credentials go to your network&#x27;s proxy. They serve every page");
    });

    it("tells that the agent waits for the developer, and that it cannot answer", () => {
        const agents = agentsOf({
            "tab-a": { browsertabid: "tab-a", agentname: "Claude", state: "active", origin: "opened" },
        });
        const html = render(modelWith(Ask), "tab-a", { agents });
        expect(html).toContain('data-testid="http-auth-agent-waiting"');
        expect(html).toContain(
            "Claude waits for you to sign in. An agent does not see this form and cannot answer it."
        );
        const taken = agentsOf({
            "tab-a": { browsertabid: "tab-a", agentname: "Claude", state: "takenover", origin: "opened" },
        });
        expect(render(modelWith(Ask), "tab-a", { agents: taken })).not.toContain("http-auth-agent-waiting");
    });

    it("names the agent that drives the tab, never one that does not", () => {
        const driving: AgentTab = { browsertabid: "t", agentname: "Claude", state: "active", origin: "opened" };
        expect(waitingAgentName(driving, "An agent")).toBe("Claude");
        expect(waitingAgentName({ ...driving, agentname: "  " }, "An agent")).toBe("An agent");
        expect(waitingAgentName({ ...driving, state: "takenover" }, "An agent")).toBe("");
        expect(waitingAgentName({ ...driving, state: "stopped" }, "An agent")).toBe("");
        expect(waitingAgentName(undefined, "An agent")).toBe("");
    });

    it("takes the focus into its first field only when the panel had it, and into the password on a retry", () => {
        expect(httpAuthFocusTarget(httpAuthView(Ask), true)).toBe("user");
        expect(httpAuthFocusTarget(httpAuthView({ ...Ask, refused: true, left: 2 }), true)).toBe("password");
        expect(httpAuthFocusTarget(httpAuthView(Ask), false)).toBeNull();
        expect(httpAuthFocusTarget(httpAuthView({ ...Ask, refused: true, left: 2 }), false)).toBeNull();
    });

    it("is built of the suite's field, button and callout, and every string of it has a key in both languages", () => {
        const source = readFileSync("frontend/moltenterm-shell/browser/http-auth-dialog.tsx", "utf8");
        for (const piece of ["MoltenButton", "TextField", "Callout", "PaneOverlay", "DialogFrameClass"]) {
            expect(source, piece).toContain(piece);
        }
        expect(source).not.toMatch(/<button|<input/);
        const keys = new Set<string>();
        for (const file of ["http-auth-dialog.tsx", "http-auth.ts"]) {
            const text = readFileSync(`frontend/moltenterm-shell/browser/${file}`, "utf8");
            for (const match of text.matchAll(/"(browser\.httpAuth\.\w+)"/g)) {
                keys.add(match[1]);
            }
        }
        const read = (dictionary: any, key: string) => key.split(".").reduce((node, part) => node?.[part], dictionary);
        expect(keys.size).toBeGreaterThan(10);
        for (const key of keys) {
            const english = read(en, key);
            const french = read(fr, key);
            expect(typeof english, `${key} in en`).toBe("string");
            expect(typeof french, `${key} in fr`).toBe("string");
            const names = (text: string) => Array.from(text.matchAll(/\{(\w+)\}/g), (m) => m[1]).sort();
            expect(names(french), key).toEqual(names(english));
        }
        expect(read(fr, "browser.httpAuth.insecure")).toContain(" :");
    });
});

describe("what the buttons and the keys do (#2726)", () => {
    const answerer = (shownAt: number, now: number, creds = { user: "camille.martin", pass: Password }) => {
        const model = { answer: vi.fn() };
        const clear = vi.fn();
        return {
            model,
            clear,
            answer: makeAnswerer(
                model,
                Ask,
                shownAt,
                () => creds,
                clear,
                () => now
            ),
        };
    };

    it("signs in with what the fields hold, once, then clears the password from the dialog", () => {
        const { model, clear, answer } = answerer(1000, 1000 + AnswerGuardMs);
        answer("signin");
        expect(model.answer).toHaveBeenCalledTimes(1);
        expect(model.answer).toHaveBeenCalledWith("r1", "signin", "camille.martin", Password);
        expect(clear).toHaveBeenCalledTimes(1);
    });

    it("cancels without sending any credential", () => {
        const { model, clear, answer } = answerer(1000, 1000 + AnswerGuardMs);
        answer("dismiss");
        expect(model.answer.mock.calls).toEqual([["r1", "dismiss"]]);
        expect(clear).not.toHaveBeenCalled();
    });

    it("ignores an answer within a moment of the dialog's appearing, whatever the answer", () => {
        for (const decision of ["signin", "dismiss"]) {
            const { model, clear, answer } = answerer(1000, 1000 + AnswerGuardMs - 1);
            answer(decision);
            expect(model.answer).not.toHaveBeenCalled();
            expect(clear).not.toHaveBeenCalled();
        }
    });

    it("signs in on Enter in a field, cancels on Escape anywhere, and leaves the rest to the page", () => {
        const press = (key: string, tag = "INPUT", isComposing = false) => {
            const answer = vi.fn();
            const event = {
                key,
                target: { tagName: tag },
                nativeEvent: { isComposing },
                preventDefault: vi.fn(),
                stopPropagation: vi.fn(),
            };
            onDialogKey(event as any, answer);
            return { answer, event };
        };
        const enter = press("Enter");
        expect(enter.answer).toHaveBeenCalledWith("signin");
        expect(enter.event.stopPropagation).toHaveBeenCalled();
        expect(press("Enter", "BUTTON").answer).not.toHaveBeenCalled();
        expect(press("Enter", "INPUT", true).answer).not.toHaveBeenCalled();
        const escape = press("Escape", "BUTTON");
        expect(escape.answer).toHaveBeenCalledWith("dismiss");
        expect(escape.event.stopPropagation).toHaveBeenCalled();
        expect(press("a").answer).not.toHaveBeenCalled();
        expect(press("Tab").event.preventDefault).not.toHaveBeenCalled();
    });

    it("limits what a field takes to what main accepts", () => {
        const source = readFileSync("frontend/moltenterm-shell/browser/http-auth-dialog.tsx", "utf8");
        expect(source.match(/maxLength=\{MaxCredentialLength\}/g)).toHaveLength(2);
        expect(MaxCredentialLength).toBe(4096);
    });
});

describe("the questions of a panel (#2726)", () => {
    it("tells main the credentials and removes the question", () => {
        const model = modelWith(Ask);
        model.add("tab-a", Ask);
        expect(globalStore.get(model.asksAtom)["tab-a"]).toHaveLength(1);
        model.answer("r1", "signin", "camille.martin", Password);
        expect(Api.moltentermHttpAuthAnswer.mock.calls).toEqual([["r1", "signin", "camille.martin", Password]]);
        expect(model.current("tab-a")).toBeNull();
    });

    it("sends no credential with a cancel, whatever the caller held", () => {
        const model = modelWith(Ask);
        model.answer("r1", "dismiss", "camille.martin", Password);
        expect(Api.moltentermHttpAuthAnswer.mock.calls).toEqual([["r1", "dismiss"]]);
    });

    it("lets a question go when main settles it, without answering", () => {
        const model = modelWith(Ask);
        model.remove("r1");
        model.remove("unknown");
        expect(model.current("tab-a")).toBeNull();
        expect(Api.moltentermHttpAuthAnswer).not.toHaveBeenCalled();
    });

    it("cancels what a closed tab was asked, and what a closed panel held", () => {
        const model = modelWith(Ask);
        model.add("tab-a", { ...Ask, requestid: "r2" });
        model.add("tab-b", { ...Ask, requestid: "r3" });
        model.forgetTab("tab-a");
        expect(Api.moltentermHttpAuthAnswer.mock.calls).toEqual([
            ["r1", "dismiss"],
            ["r2", "dismiss"],
        ]);
        model.dispose();
        expect(Api.moltentermHttpAuthAnswer.mock.calls.at(-1)).toEqual(["r3", "dismiss"]);
        expect(globalStore.get(SignInWaitingAtom)).toEqual({});
    });

    it("marks the panel that waits for a sign-in, however many questions it holds, until the last is gone", () => {
        const model = modelWith(Ask);
        expect(globalStore.get(SignInWaitingAtom)).toEqual({ "block-1": 1 });
        model.add("tab-b", { ...Ask, requestid: "r2" });
        expect(globalStore.get(SignInWaitingAtom)).toEqual({ "block-1": 2 });
        model.remove("r1");
        expect(globalStore.get(SignInWaitingAtom)).toEqual({ "block-1": 1 });
        model.answer("r2", "dismiss");
        expect(globalStore.get(SignInWaitingAtom)).toEqual({});
        new HttpAuthModel().add("tab-a", Ask);
        expect(globalStore.get(SignInWaitingAtom)).toEqual({});
    });
});

describe("the password reaches only the answer to main (#2726)", () => {
    it("is in no atom, no store and no markup, before, through and after the answer", () => {
        const model = modelWith({ ...Ask, refused: true, left: 2, user: "camille.martin" });
        const before = render(model);
        const answerer = makeAnswerer(
            model,
            Ask,
            0,
            () => ({ user: "camille.martin", pass: Password }),
            () => {},
            () => 10_000
        );
        answerer("signin");
        const everywhere = JSON.stringify({
            asks: globalStore.get(model.asksAtom),
            waiting: globalStore.get(SignInWaitingAtom),
            model: Object.keys(model),
            html: [before, render(model)],
        });
        expect(everywhere).not.toContain(Password);
        expect(everywhere).not.toContain("secret");
        expect(Api.moltentermHttpAuthAnswer.mock.calls).toEqual([["r1", "signin", "camille.martin", Password]]);
    });

    it("never goes through the RPC, a setting, the browser's storage or a log", () => {
        for (const file of ["http-auth-store.ts", "http-auth-dialog.tsx", "http-auth.ts"]) {
            const source = readFileSync(`frontend/moltenterm-shell/browser/${file}`, "utf8");
            for (const word of [
                "RpcApi",
                "TabRpcClient",
                "wshclient",
                "SetConfigCommand",
                "localStorage",
                "sessionStorage",
                "indexedDB",
                "console.",
                "data-pass",
                "dangerouslySetInnerHTML",
            ]) {
                expect(source, `${file}: ${word}`).not.toContain(word);
            }
        }
    });

    it("keeps the password in the field's own state, typed as a password, switched off for completion", () => {
        const source = readFileSync("frontend/moltenterm-shell/browser/http-auth-dialog.tsx", "utf8");
        expect(source).toMatch(/type="password"/);
        expect(source.match(/autoComplete="off"/g)).toHaveLength(2);
        expect(source.match(/spellCheck=\{false\}/g)).toHaveLength(2);
        expect(source).not.toMatch(/\bglobalStore\b|\buseAtom\(|\batom\(/);
    });
});
