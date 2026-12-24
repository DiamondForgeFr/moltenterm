// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// What the window gives the message field of a terminal (FR-CONV-003, #3070): the facts it reads of the agent, one model per
// terminal while the terminal lives, and nothing left of it once the terminal's conversation is forgotten.

import { getAllBlockComponentModels, getFocusedBlockId } from "@/app/store/global";
import { globalStore } from "@/app/store/jotaiStore";
import { atom } from "jotai";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AgentStateInfo } from "../../agent-state-model";
import { MoltentermBrowserView } from "../../browser/browser-model";
import { fileConfineScope } from "../../file-confine/file-confine";
import { forgetKept, keep, keptOf } from "../conversation-kept";
import { ComposerDeps, NoFacts, NoGate, sameFacts } from "./composer-model";
import {
    composerOf,
    factsOf,
    forgetComposer,
    resetComposers,
    setComposerDeps,
    windowComposerDeps,
} from "./composer-window";
import {
    dropConversationImages,
    listConversationCommands,
    listConversationFiles,
    stageConversationImage,
} from "./composer-wire";

vi.mock("./composer-wire", () => ({
    sendConversationMessage: vi.fn(),
    interruptAgent: vi.fn(),
    stageConversationImage: vi.fn(),
    dropConversationImages: vi.fn(),
    listConversationFiles: vi.fn(),
    listConversationCommands: vi.fn(),
}));
vi.mock("../../agent-state-store", () => ({
    AgentStates: { getInstance: () => ({ blockAtom: () => atom(null) }) },
}));
vi.mock("@/app/store/global", async (importOriginal) => {
    const { atom: makeAtom } = await import("jotai");
    return {
        ...(await importOriginal<typeof import("@/app/store/global")>()),
        atoms: { workspace: makeAtom({ meta: { "molten:context": "workshop" } }) },
        getAllBlockComponentModels: vi.fn(() => []),
        getFocusedBlockId: vi.fn(() => ""),
    };
});
vi.mock("@/app/store/wos", async (importOriginal) => {
    const { atom: makeAtom } = await import("jotai");
    return {
        ...(await importOriginal<typeof import("@/app/store/wos")>()),
        getWaveObjectAtom: () => makeAtom({ meta: { connection: "" } }),
    };
});
vi.mock("@/app/store/client-model", async () => {
    const { atom: makeAtom } = await import("jotai");
    return { ClientModel: { getInstance: () => ({ clientAtom: makeAtom({ meta: {} }) }) } };
});
vi.mock("../../file-confine/file-confine", () => ({ fileConfineScope: vi.fn(() => ({ root: "/work/project" })) }));

const claude: AgentStateInfo = {
    blockid: "b1",
    agent: "claude",
    agentname: "Claude Code",
    firstname: "Jules",
    state: "idle",
    started: 7,
    hooked: true,
    version: 1,
};

afterEach(() => {
    resetComposers();
    setComposerDeps(windowComposerDeps);
});

describe("the facts the field reads of the agent", () => {
    it("are none without an agent", () => {
        expect(factsOf(null)).toBe(NoFacts);
        expect(factsOf({ blockid: "b1", version: 1 })).toBe(NoFacts);
    });

    it("name the agent by its first name, else by its tool", () => {
        expect(factsOf(claude).name).toBe("Jules");
        expect(factsOf({ ...claude, firstname: "" }).name).toBe("Claude Code");
    });

    it("say it works only when its own prompt works", () => {
        expect(factsOf(claude).working).toBe(false);
        expect(factsOf({ ...claude, state: "working" }).working).toBe(true);
        expect(factsOf({ ...claude, state: "working", background: true }).working).toBe(false);
    });

    it("say the conversation's state line draws its loader while the agent works, in its prompt or in the background", () => {
        expect(factsOf(claude).lineLoads).toBe(false);
        expect(factsOf({ ...claude, state: "working" }).lineLoads).toBe(true);
        expect(factsOf({ ...claude, state: "working", background: true })).toMatchObject({
            working: false,
            lineLoads: true,
        });
        expect(factsOf({ ...claude, state: "waiting" }).lineLoads).toBe(false);
    });

    it("are the same facts only while the loader of the state line is the same too", () => {
        const idle = factsOf(claude);
        expect(sameFacts(idle, factsOf({ ...claude }))).toBe(true);
        expect(sameFacts(idle, factsOf({ ...claude, state: "working", background: true }))).toBe(false);
    });

    it("say it waits for an answer", () => {
        expect(factsOf({ ...claude, state: "waiting" })).toMatchObject({ waiting: true, working: false });
    });

    it("tell one run from another", () => {
        const first = factsOf(claude).run;
        expect(first).not.toBe("");
        expect(factsOf({ ...claude, started: 8 }).run).not.toBe(first);
        expect(factsOf({ ...claude, state: "working" }).run).toBe(first);
    });

    it("carry the start of the run, which a message names so that another run is never typed into", () => {
        expect(factsOf(claude).started).toBe(7);
        expect(factsOf({ ...claude, started: undefined }).started).toBe(0);
    });

    it("carry the model the agent says it runs, by its name when it gave one, and none when it gave none", () => {
        expect(factsOf(claude).model).toBe("");
        expect(factsOf({ ...claude, model: "claude-opus-5-6" }).model).toBe("claude-opus-5-6");
        expect(factsOf({ ...claude, model: "claude-opus-5-6", modelname: "Opus 5.6" }).model).toBe("Opus 5.6");
        expect(sameFacts(factsOf(claude), factsOf({ ...claude, modelname: "Opus 5.6" }))).toBe(false);
    });
});

describe("the windows' own dependencies", () => {
    it("read the agent of the terminal through atoms that stay the same while the facts do", () => {
        const deps = windowComposerDeps("b1");
        const first = globalStore.get(deps.facts);
        expect(first).toBe(NoFacts);
        expect(globalStore.get(deps.facts)).toBe(first);
    });
});

describe("the calls the field makes for images, files and commands", () => {
    beforeEach(() => {
        // A page that throws is logged, which one of these tests provokes on purpose.
        vi.spyOn(console, "error").mockImplementation(() => {});
        vi.mocked(stageConversationImage).mockReset();
        vi.mocked(dropConversationImages).mockReset();
        vi.mocked(listConversationFiles).mockReset();
        vi.mocked(listConversationCommands).mockReset();
        vi.mocked(getAllBlockComponentModels).mockReset().mockReturnValue([]);
        vi.mocked(getFocusedBlockId).mockReset().mockReturnValue("");
    });

    it("name the terminal of the field, and no other", () => {
        const { attach } = windowComposerDeps("b7");
        void attach.stage("QUJD");
        void attach.drop(["i1"]);
        void attach.listCommands();
        expect(stageConversationImage).toHaveBeenCalledWith("b7", "QUJD");
        expect(dropConversationImages).toHaveBeenCalledWith("b7", ["i1"]);
        expect(listConversationCommands).toHaveBeenCalledWith("b7");
    });

    it("list the files inside the bound of the terminal's workspace, read when the writer asks", () => {
        const { attach } = windowComposerDeps("b7");
        void attach.listFiles("app");
        expect(listConversationFiles).toHaveBeenCalledWith("b7", "app", "/work/project");
        vi.mocked(fileConfineScope).mockReturnValueOnce(null);
        void attach.listFiles("app");
        expect(listConversationFiles).toHaveBeenLastCalledWith("b7", "app", "");
    });

    const browser = (viewType: string, capture: () => Promise<unknown>, blockId = "web1") =>
        ({ viewModel: { viewType, blockId, activeWebview: () => ({ capturePage: capture }) } }) as never;
    const dataUrl = `data:image/png;base64,${Buffer.from([137, 80, 78, 71]).toString("base64")}`;

    it("say there is no page to capture when the window shows no browser panel", async () => {
        expect(await windowComposerDeps("b7").attach.capturePage()).toEqual({ reason: "nopage" });
        vi.mocked(getAllBlockComponentModels).mockReturnValue([
            { viewModel: { viewType: "term", blockId: "t1" } } as never,
        ]);
        expect(await windowComposerDeps("b7").attach.capturePage()).toEqual({ reason: "nopage" });
    });

    it("take the picture of the focused browser panel as an image, from its bytes", async () => {
        const other = vi.fn(async () => ({ isEmpty: () => false, toDataURL: () => dataUrl }));
        const focused = vi.fn(async () => ({ isEmpty: () => false, toDataURL: () => dataUrl }));
        vi.mocked(getAllBlockComponentModels).mockReturnValue([
            browser(MoltentermBrowserView, other, "web1"),
            browser(MoltentermBrowserView, focused, "web2"),
        ]);
        vi.mocked(getFocusedBlockId).mockReturnValue("web2");
        const got = await windowComposerDeps("b7").attach.capturePage();
        expect(focused).toHaveBeenCalledTimes(1);
        expect(other).not.toHaveBeenCalled();
        expect("blob" in got).toBe(true);
        if ("blob" in got) {
            expect(got.blob.type).toBe("image/png");
            expect(new Uint8Array(await got.blob.arrayBuffer())).toEqual(new Uint8Array([137, 80, 78, 71]));
        }
    });

    it("take the first browser panel when none has the focus", async () => {
        const first = vi.fn(async () => ({ isEmpty: () => false, toDataURL: () => dataUrl }));
        vi.mocked(getAllBlockComponentModels).mockReturnValue([browser(MoltentermBrowserView, first)]);
        const got = await windowComposerDeps("b7").attach.capturePage();
        expect("blob" in got).toBe(true);
    });

    it("say it failed for an empty picture, a picture that is not a PNG, or a page that throws", async () => {
        const failing = async (capture: () => Promise<unknown>) => {
            vi.mocked(getAllBlockComponentModels).mockReturnValue([browser(MoltentermBrowserView, capture)]);
            return windowComposerDeps("b7").attach.capturePage();
        };
        expect(await failing(async () => ({ isEmpty: () => true, toDataURL: () => dataUrl }))).toEqual({
            reason: "failed",
        });
        expect(
            await failing(async () => ({ isEmpty: () => false, toDataURL: () => "data:text/html;base64,AAAA" }))
        ).toEqual({ reason: "failed" });
        expect(
            await failing(async () => {
                throw new Error("gone");
            })
        ).toEqual({ reason: "failed" });
    });
});

describe("the model of each terminal", () => {
    const fake = (): ComposerDeps => ({
        ...NoGate,
        facts: atom(NoFacts),
        send: vi.fn(),
        interrupt: vi.fn(),
        now: () => 0,
        after: () => () => {},
        gotoTerminal: () => {},
    });

    it("is one per terminal, found again", () => {
        setComposerDeps(fake);
        expect(composerOf("t1")).toBe(composerOf("t1"));
        expect(composerOf("t1")).not.toBe(composerOf("t2"));
    });

    it("is dropped, with the text kept for the terminal, when the terminal's conversation is forgotten", () => {
        setComposerDeps(fake);
        const model = composerOf("t3");
        model.edit("a text");
        expect(keptOf("t3").draft).toBe("a text");
        forgetKept("t3");
        expect(keptOf("t3")).toBeNull();
        expect(composerOf("t3")).not.toBe(model);
        expect(globalStore.get(composerOf("t3").draftAtom)).toBe("");
        forgetComposer("t3");
    });

    it("finds the text kept before it existed", () => {
        setComposerDeps(fake);
        keep("t4", { draft: "written before" });
        expect(globalStore.get(composerOf("t4").draftAtom)).toBe("written before");
        forgetKept("t4");
    });
});
