// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The window's side of Brokk's tips (FR-BOSS-015, #2941): the memory kept in the client's meta for every window, the setting
// that turns the tips off, and the facts a tip is decided on. The rules themselves are brokk-tips.test.ts's.

import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/app/store/jotaiStore", async () => ({ globalStore: (await import("jotai")).createStore() }));
const m = vi.hoisted(() => ({
    setConfig: vi.fn(async (_client: unknown, _settings: Record<string, unknown>) => {}),
    overlay: false,
    client: { clientAtom: null as unknown, clientId: "c1" as string },
}));
vi.mock("@/app/store/wshclientapi", () => ({
    RpcApi: { SetMetaCommand: vi.fn(async () => {}), SetConfigCommand: m.setConfig },
}));
vi.mock("@/app/store/wshrpcutil", () => ({ TabRpcClient: {} }));
vi.mock("@/app/store/wos", () => ({ makeORef: (type: string, id: string) => `${type}:${id}` }));
vi.mock("@/app/store/client-model", () => ({ ClientModel: { getInstance: () => m.client } }));
vi.mock("@/app/store/global", async () => {
    const { atom } = await import("jotai");
    const { globalStore } = await import("@/app/store/jotaiStore");
    const tipsSetting = atom(undefined as unknown);
    return { globalStore, getSettingsKeyAtom: () => tipsSetting, tipsSetting };
});
vi.mock("../agent-queue/queue-store", async () => {
    const { atom } = await import("jotai");
    const model = { questionAtom: atom<unknown>(null) };
    return { QueueManager: { getInstance: () => model } };
});
vi.mock("./boss-store", async () => {
    const { atom } = await import("jotai");
    const model = { cardOpenAtom: atom(false), talkingAtom: atom(false) };
    return { BossBubbleModel: { getInstance: () => model } };
});
vi.mock("./brokk-colleague-store", async () => {
    const { atom } = await import("jotai");
    const model = { momentsAtom: atom<unknown[]>([]) };
    return { BrokkColleagueModel: { getInstance: () => model } };
});
vi.mock("./brokk-expressions", async () => {
    const { atom } = await import("jotai");
    const model = { lastKeyAtAtom: atom<number>(null), lastInputAt: null as number };
    return { BrokkExpressionsModel: { getInstance: () => model } };
});
vi.mock("./brokk-hub-store", async () => {
    const { atom } = await import("jotai");
    const { DefaultVisitSettings } = await import("./brokk-visit-events");
    const model = { settingsAtom: atom(DefaultVisitSettings) };
    return { BrokkHubModel: { getInstance: () => model }, brokkOverlayOpen: () => m.overlay };
});

import * as globalMock from "@/app/store/global";
import { globalStore } from "@/app/store/jotaiStore";
import { QueueManager } from "../agent-queue/queue-store";
import { BossBubbleModel } from "./boss-store";
import { BrokkColleagueModel } from "./brokk-colleague-store";
import { BrokkExpressionsModel } from "./brokk-expressions";
import { BrokkHubModel } from "./brokk-hub-store";
import { HeardMetaKey, TipsMetaKey } from "./brokk-marks";
import { BrokkMarks } from "./brokk-marks-store";
import { BrokkTipCatalogue, decodeTips, EmptyTips } from "./brokk-tips";
import { BrokkTipsModel } from "./brokk-tips-store";
import { DefaultVisitSettings } from "./brokk-visit-events";

const tipsSetting = (globalMock as any).tipsSetting;
const boss = BossBubbleModel.getInstance() as any;
const colleague = BrokkColleagueModel.getInstance() as any;
const expressions = BrokkExpressionsModel.getInstance() as any;
const hub = BrokkHubModel.getInstance() as any;
const queue = QueueManager.getInstance() as any;

const at = (day: number, hour: number, minute = 0) => new Date(2026, 11, day, hour, minute, 0).getTime();
const Surface = { visible: true, sceneUp: false, cue: false, helloUp: false };

// The client's meta, as every window of this computer sees it.
function metaFixture(initial: Record<string, unknown>) {
    let meta = initial;
    const listeners = new Set<() => void>();
    const writes: Record<string, unknown>[] = [];
    BrokkMarks.getInstance().useDeps({
        now: () => at(10, 14),
        read: () => meta,
        write: (patch) => void writes.push(patch),
        subscribe: (listener) => {
            listeners.add(listener);
            return () => listeners.delete(listener);
        },
    });
    const echo = (next: Record<string, unknown>) => {
        meta = next;
        listeners.forEach((listener) => listener());
    };
    return { writes, echo };
}

beforeEach(() => {
    BrokkMarks.resetInstance();
    BrokkTipsModel.resetInstance();
    m.overlay = false;
    m.setConfig.mockClear();
    globalStore.set(tipsSetting, undefined);
    globalStore.set(boss.cardOpenAtom, false);
    globalStore.set(boss.talkingAtom, false);
    globalStore.set(colleague.momentsAtom, []);
    globalStore.set(expressions.lastKeyAtAtom, null);
    globalStore.set(hub.settingsAtom, DefaultVisitSettings);
    globalStore.set(queue.questionAtom, null);
    expressions.lastInputAt = null;
});

describe("the memory of the tips is shared by every window", () => {
    it("starts empty, and reads what the meta holds", () => {
        const f = metaFixture({ [HeardMetaKey]: 500 });
        const tips = BrokkTipsModel.getInstance();
        expect(tips.memory()).toEqual(EmptyTips);
        const told = { v: 1, day: "2026-12-10", last: "topfield", seen: ["topfield"] };
        f.echo({ [HeardMetaKey]: 500, [TipsMetaKey]: JSON.stringify(told) });
        expect(tips.memory()).toEqual({ day: "2026-12-10", last: "topfield", seen: ["topfield"], asked: [] });
    });

    it("writes a question put to the developer as a change of the meta, the round of tips left alone", () => {
        const f = metaFixture({ [HeardMetaKey]: 500 });
        const tips = BrokkTipsModel.getInstance();
        const question = { ask: "priorities", dir: "", ticket: 0, projects: 3, tasks: 9 };
        tips.noteAsked(question, at(10, 14));
        expect(f.writes).toHaveLength(1);
        expect(decodeTips(f.writes[0][TipsMetaKey])).toEqual({
            day: "2026-12-10",
            last: "",
            seen: [],
            asked: ["priorities"],
        });
        expect(tips.memory().asked).toEqual(["priorities"]);
    });

    it("writes a tip seen as a change of the meta: the day, the last tip and the round", () => {
        const f = metaFixture({ [HeardMetaKey]: 500 });
        BrokkTipsModel.getInstance().noteSeen(BrokkTipCatalogue[0], at(10, 14));
        expect(f.writes).toHaveLength(1);
        expect(decodeTips(f.writes[0][TipsMetaKey])).toMatchObject({ last: "topfield", seen: ["topfield"] });
        expect(BrokkTipsModel.getInstance().memory()).toMatchObject({ last: "topfield", seen: ["topfield"] });
    });

    it("keeps the tip another window told when both write at once", () => {
        const f = metaFixture({ [HeardMetaKey]: 500 });
        const stop = BrokkMarks.getInstance().start();
        const tips = BrokkTipsModel.getInstance();
        tips.noteSeen(BrokkTipCatalogue[1], at(10, 14));
        // Another window told the first tip from the same reading, and its write lands before this window's echo.
        const theirs = JSON.stringify({ v: 1, day: "2026-12-10", last: "topfield", seen: ["topfield"] });
        f.echo({ [HeardMetaKey]: 500, [TipsMetaKey]: theirs });
        const retried = f.writes[f.writes.length - 1][TipsMetaKey];
        expect(decodeTips(retried).seen.sort()).toEqual(["newview", "topfield"]);
        stop();
    });

    it("is part of the marks the meta carries for every window", () => {
        expect(TipsMetaKey).toBe("moltenterm:brokktips");
    });
});

describe("the setting", () => {
    it("is on unless the developer turned the tips off", () => {
        const tips = BrokkTipsModel.getInstance();
        expect(globalStore.get(tips.onAtom)).toBe(true);
        globalStore.set(tipsSetting, true);
        expect(globalStore.get(tips.onAtom)).toBe(true);
        globalStore.set(tipsSetting, false);
        expect(globalStore.get(tips.onAtom)).toBe(false);
    });

    it("is turned off by writing it, from the bubble's own action", () => {
        BrokkTipsModel.getInstance().turnOff();
        expect(m.setConfig).toHaveBeenCalledTimes(1);
        expect(m.setConfig).toHaveBeenCalledWith({}, { "boss:tips": false });
    });
});

describe("the facts a tip is decided on", () => {
    it("are read at the moment they are needed, from his group, his talk, the hello, the keys and the quiet hours", () => {
        const tips = BrokkTipsModel.getInstance();
        tips.useDeps({ now: () => at(10, 14), front: () => true });
        expressions.lastInputAt = at(10, 14) - 3000;
        globalStore.set(expressions.lastKeyAtAtom, at(10, 14) - 9000);
        expect(tips.facts(Surface)).toEqual({
            now: at(10, 14),
            on: true,
            visible: true,
            front: true,
            quiet: false,
            overlay: false,
            groupOpen: false,
            sceneUp: false,
            cue: false,
            helloWaiting: false,
            helloUp: false,
            talking: false,
            lastKeyAt: at(10, 14) - 9000,
            lastInputAt: at(10, 14) - 3000,
            queue: null,
        });
        globalStore.set(boss.cardOpenAtom, true);
        globalStore.set(boss.talkingAtom, true);
        globalStore.set(tipsSetting, false);
        m.overlay = true;
        expect(tips.facts({ visible: false, sceneUp: true, cue: true, helloUp: true })).toMatchObject({
            on: false,
            visible: false,
            overlay: true,
            groupOpen: true,
            talking: true,
            sceneUp: true,
            cue: true,
            helloUp: true,
        });
    });

    it("tells what the queue needs him to answer", () => {
        const tips = BrokkTipsModel.getInstance();
        tips.useDeps({ now: () => at(10, 14), front: () => true });
        const question = { ask: "project:/work/notes", dir: "/work/notes", ticket: 12, projects: 1, tasks: 1 };
        globalStore.set(queue.questionAtom, question);
        expect(tips.facts(Surface).queue).toBe(question);
    });

    it("tells a hello that waits to be shown, and not one that was shown", () => {
        const tips = BrokkTipsModel.getInstance();
        tips.useDeps({ now: () => at(10, 14), front: () => true });
        globalStore.set(colleague.momentsAtom, [{ id: "hello:1", kind: "hello" }]);
        expect(tips.facts(Surface).helloWaiting).toBe(true);
        globalStore.set(colleague.momentsAtom, [{ id: "hello:1", kind: "hello", shownAt: at(10, 13) }]);
        expect(tips.facts(Surface).helloWaiting).toBe(false);
        globalStore.set(colleague.momentsAtom, [{ id: "break:1", kind: "break" }]);
        expect(tips.facts(Surface).helloWaiting).toBe(false);
    });

    it("tells the quiet hours of the visits, which his tips keep", () => {
        const tips = BrokkTipsModel.getInstance();
        tips.useDeps({ now: () => at(10, 14), front: () => true });
        globalStore.set(hub.settingsAtom, { ...DefaultVisitSettings, quiet: { on: true, from: 13 * 60, to: 15 * 60 } });
        expect(tips.facts(Surface).quiet).toBe(true);
        globalStore.set(hub.settingsAtom, { ...DefaultVisitSettings, quiet: { on: true, from: 20 * 60, to: 22 * 60 } });
        expect(tips.facts(Surface).quiet).toBe(false);
        globalStore.set(hub.settingsAtom, {
            ...DefaultVisitSettings,
            quiet: { on: false, from: 13 * 60, to: 15 * 60 },
        });
        expect(tips.facts(Surface).quiet).toBe(false);
    });

    it("holds the strip out of the collapsed sidebar only while a tip is up", () => {
        const tips = BrokkTipsModel.getInstance();
        expect(globalStore.get(tips.upAtom)).toBe(false);
        tips.setUp(true);
        expect(globalStore.get(tips.upAtom)).toBe(true);
        tips.setUp(true);
        tips.setUp(false);
        expect(globalStore.get(tips.upAtom)).toBe(false);
    });
});
