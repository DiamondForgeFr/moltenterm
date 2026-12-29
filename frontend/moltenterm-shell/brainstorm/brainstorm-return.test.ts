// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

import { beforeEach, describe, expect, it, vi } from "vitest";

const gate = { allowed: true };

vi.mock("@/app/store/jotaiStore", async () => ({ globalStore: (await import("jotai")).createStore() }));
vi.mock("@/app/store/global", async () => {
    const { atom } = await import("jotai");
    return {
        atoms: { uiContext: atom({ windowid: "w1" }), workspace: atom({ oid: "ws-9" }), staticTabId: atom("tab-a") },
        getApi: () => ({ moltentermSystemNotifyHold: () => {} }),
    };
});
vi.mock("@/app/store/wshclientapi", () => ({ RpcApi: { SetMetaCommand: () => {} } }));
vi.mock("@/app/store/wshrpcutil", () => ({ TabRpcClient: { wshRpcCall: vi.fn() } }));
vi.mock("@/app/store/wps", () => ({ waveEventSubscribeSingle: () => () => {} }));
vi.mock("../build/current-build", () => ({ currentBrainstormAllowed: () => gate.allowed }));
vi.mock("../i18n/i18n", () => ({
    t: (key: string, vars?: any) => (vars?.name ? `${key}(${vars.name})` : key),
    tCount: (key: string, count: number) => `${key}:${count}`,
}));
vi.mock("../notifications-model", () => ({ notificationTitle: (e: any) => e.title }));
vi.mock("../toast-store", () => ({ showToast: () => {} }));
vi.mock("../agent-state-store", async () => {
    const { atom } = await import("jotai");
    const dataAtom = atom({ states: {}, versions: {} });
    return { AgentStates: { getInstance: () => ({ dataAtom }) } };
});
vi.mock("../notifications-store", async () => {
    const { atom } = await import("jotai");
    const { globalStore } = await import("@/app/store/jotaiStore");
    const entriesAtom = atom([]);
    return {
        MoltentermNotifications: { getInstance: () => ({ entriesAtom, entries: () => globalStore.get(entriesAtom) }) },
    };
});
vi.mock("../tab-activity", async () => {
    const { atom } = await import("jotai");
    const onScreenAtom = atom(true);
    return {
        TabActivity: { getInstance: () => ({ onScreenAtom, every: () => () => {} }) },
        whileShown: () => ({}),
    };
});
vi.mock("../sidebar/sidebar-store", async () => {
    const { atom } = await import("jotai");
    const { globalStore } = await import("@/app/store/jotaiStore");
    const hiddenAtom = atom(false);
    const windowMetaAtom = atom({});
    return {
        SidebarModel: {
            getInstance: () => ({
                hiddenAtom,
                windowMetaAtom,
                isEnabled: () => true,
                isHidden: () => globalStore.get(hiddenAtom),
                setHidden: (hidden: boolean) => globalStore.set(hiddenAtom, hidden),
            }),
        },
    };
});
vi.mock("../boss/boss-store", async () => {
    const { atom } = await import("jotai");
    const { globalStore } = await import("@/app/store/jotaiStore");
    const cardOpenAtom = atom(false);
    const nameAtom = atom("Brokk");
    const boss = {
        cardOpenAtom,
        nameAtom,
        openCard: () => globalStore.set(cardOpenAtom, true),
        closeCard: () => globalStore.set(cardOpenAtom, false),
        pinCard: () => {},
        showPanel: vi.fn(),
    };
    return { BossBubbleModel: { getInstance: () => boss } };
});
vi.mock("../boss/brokk-hub-store", async () => {
    const { atom } = await import("jotai");
    const sessionBlockAtom = atom(null);
    return { BrokkHubModel: { getInstance: () => ({ sessionBlockAtom }) } };
});

import { globalStore } from "@/app/store/jotaiStore";
import { BrokkSession, TalkCommand, TalkOpCommand, TalkView } from "../boss/brokk-session";
import {
    BrainstormModel,
    CloseCommand,
    FindCommand,
    ListCommand,
    LoadCommand,
    NewCommand,
    OpenCommand,
    StateCommand,
} from "./brainstorm-store";

// What wavesrv does with a text it gave back, as far as this page can tell: it keeps it until a field claims it, and gives the
// same text again to the same claim. The Go tests (talktyping_test.go) prove the rest against the real talk, and replay the
// moves recorded here in the order this page sends them.
let ops: { op: string; data: any }[];
let returned: Record<string, string>;
let claims: Record<string, string>;
let conversation: string;
let rev: number;
let swap: number;
let open: boolean;
let current: any;

const folder = (slug: string, title: string, updated: number) => ({
    id: `id-${slug}`,
    slug,
    title,
    dir: `/synthetic/Brainstorms/${slug}`,
    created: 1,
    updated,
    state: "open",
    turns: 0,
});

function talk(): TalkView {
    return {
        rev,
        instance: "w1",
        conversation: conversation as any,
        main: [],
        brainstorm: [],
        state: { phase: "idle" } as any,
        epoch: 3,
        returned: { ...returned },
    };
}

async function wavesrv(command: string, data: any): Promise<any> {
    if (command === TalkCommand) {
        return talk();
    }
    if (command !== TalkOpCommand) {
        return null;
    }
    ops.push({ op: data.op, data });
    if (data.op === "switch") {
        conversation = data.conversation;
    }
    if (data.op === "take") {
        let text = claims[data.key];
        if (text === undefined) {
            text = returned[data.conversation] ?? "";
            delete returned[data.conversation];
            claims[data.key] = text;
        }
        rev++;
        return { text, view: talk() };
    }
    rev++;
    return { text: "", view: talk() };
}

function brainstormState(): any {
    return {
        allowed: true,
        open,
        version: rev,
        swap,
        cantrash: true,
        brainstorm: current ?? undefined,
        graph: { schema: 1, rev: 0, centre: "c", nodes: [], links: [] },
    };
}

const folders = [folder("kids-video", "A safe video app", 30)];

async function brainstormSrv(command: string, data: any): Promise<any> {
    if (command === ListCommand) {
        return { brainstorms: folders };
    }
    if (command === FindCommand) {
        return {};
    }
    if (command === LoadCommand) {
        const match = folders.find((f) => f.slug === data.slug);
        open = true;
        current = match;
        swap++;
        return {
            state: brainstormState(),
            resumefile: `brainstorm-resume-${match.slug}-0123456789abcdef.md`,
            turns: [{ turn: 1, at: 1, role: "you", text: "About it" }],
        };
    }
    if (command === NewCommand) {
        open = true;
        current = null;
        swap++;
        return { state: brainstormState() };
    }
    if (command === OpenCommand) {
        open = true;
    }
    if (command === CloseCommand) {
        open = false;
    }
    if (command === StateCommand || command === OpenCommand || command === CloseCommand) {
        return brainstormState();
    }
    return brainstormState();
}

async function settle(): Promise<void> {
    for (let i = 0; i < 20; i++) {
        await Promise.resolve();
        await new Promise((resolve) => setTimeout(resolve, 0));
    }
}

function startPage(): { model: BrainstormModel; session: BrokkSession } {
    const session = BrokkSession.getInstance();
    session.useCall(wavesrv as any);
    const model = BrainstormModel.getInstance();
    model.useCall(brainstormSrv);
    model.start();
    return { model, session };
}

beforeEach(() => {
    BrainstormModel.resetInstance();
    BrokkSession.resetInstance();
    ops = [];
    returned = {};
    claims = {};
    conversation = "brainstorm";
    rev = 1;
    swap = 0;
    open = false;
    current = null;
    gate.allowed = true;
});

// Review of #3108 (second trial): the message of a brainstorm that was being typed when the developer moved on goes back to
// the brainstorm's field if its agent did not take it. Whatever this page's store does meanwhile (it starts another idea,
// resumes one, closes the mode), the text stays with wavesrv until the field claims it, and reaches the field once.
describe("the way of a text given back, from the leave to the field (#3108)", () => {
    it("reaches the field of the brainstorm after the page's store started another idea", async () => {
        const { model, session } = startPage();
        await settle();
        returned.brainstorm = "idea two";
        await session.refresh();
        expect(globalStore.get(session.returnedAtom)).toBe("idea two");
        ops.length = 0;
        await model.newIdea();
        await settle();
        expect(ops.map((o) => o.op)).toEqual(["return", "switch", "stop", "show", "local", "lead"]);
        expect(ops.map((o) => o.op)).not.toContain("take");
        expect(globalStore.get(session.returnedAtom)).toBe("idea two");
        expect(await session.takeReturned()).toBe("idea two");
        expect(await session.takeReturned()).toBeNull();
        expect(returned).toEqual({});
    });

    it("reaches it after the page's store resumed a brainstorm, and names the file of that resume", async () => {
        const { model, session } = startPage();
        await settle();
        returned.brainstorm = "idea two";
        await session.refresh();
        ops.length = 0;
        expect(await model.load("kids-video")).toBe(true);
        await settle();
        expect(ops.map((o) => o.op)).toEqual(["return", "switch", "stop", "show", "local", "lead"]);
        expect(ops[5].data).toMatchObject({ resume: "brainstorm-resume-kids-video-0123456789abcdef.md" });
        expect(await session.takeReturned()).toBe("idea two");
        expect(await session.takeReturned()).toBeNull();
    });

    it("reaches it after the page's store closed the mode, and a claim asked twice gives the same text", async () => {
        const { model, session } = startPage();
        await settle();
        await model.load("kids-video");
        await settle();
        returned.brainstorm = "idea two";
        await session.refresh();
        ops.length = 0;
        await model.end();
        await settle();
        expect(ops.map((o) => o.op)).toEqual(["leave", "switch", "lead"]);
        expect(ops[0].data).toMatchObject({ op: "leave", conversation: "brainstorm" });
        expect(ops[1].data).toMatchObject({ op: "switch", conversation: "main" });
        // The ordinary field has nothing to take: the text waits for the brainstorm's own field, shown again.
        expect(await session.takeReturned()).toBeNull();
        session.switchConversation("brainstorm");
        await settle();
        await session.refresh();
        expect(await session.takeReturned()).toBe("idea two");
        const claim = ops.find((o) => o.op === "take").data.key;
        const again = (await wavesrv(TalkOpCommand, { op: "take", conversation: "brainstorm", key: claim })).text;
        expect(again).toBe("idea two");
        const other = (await wavesrv(TalkOpCommand, { op: "take", conversation: "brainstorm", key: "another" })).text;
        expect(other).toBe("");
    });
});
