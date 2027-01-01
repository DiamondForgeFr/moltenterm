// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The companion's Agents block as the message field's element opens it (#3211): the agent that waits for the developer comes
// first and says so, the ones that ended say how and when, and the block answers the request: in view, lit for a moment, on the
// failure that was not seen yet, which is seen from then on. Invented agents, and a page that has no DOM: the block's element
// is a stand-in that notes what is asked of it.

import { globalStore } from "@/app/store/jotaiStore";
import { RpcApi } from "@/app/store/wshclientapi";
import type { PrimitiveAtom } from "jotai";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AgentStateInfo } from "../agent-state-model";
import { runComponent, type RunningComponent } from "../component-fixture";
import { I18nModel } from "../i18n/i18n";
import { AgentsBlockBody } from "./companion-agents";
import { blockRequestAtom, forgetBlockRequest, requestBlock } from "./companion-block-request";
import { FlowPlacedEvent } from "./companion-flow-model";
import type { CompanionSubagent, CompanionView } from "./companion-model";
import { agentsView, finishedLabel, finishedSubagents, MaxFinishedRows } from "./companion-recap-model";
import { CompanionWork } from "./companion-work";
import { FailuresSeenMetaKey } from "./failures-seen";

const m = vi.hoisted(() => ({ seen: null as unknown }));

vi.mock("react", async (original) => (await import("../component-fixture")).withHooks(await original<object>()));
vi.mock("jotai", async (original) => (await import("../component-fixture")).withAtoms(await original<object>()));
vi.mock("@/app/store/global", async () => {
    const { atom } = await import("jotai");
    const off = atom(false);
    m.seen = atom(null);
    const nothing = atom(null);
    return {
        openLink: vi.fn(),
        getSettingsKeyAtom: () => off,
        getBlockMetaKeyAtom: (_id: string, key: string) => (key === "molten:agentfailuresseen" ? m.seen : nothing),
        getApi: () => ({}),
    };
});
vi.mock("@/app/store/contextmenu", () => ({
    ContextMenuModel: { getInstance: () => ({ showContextMenu: vi.fn() }) },
}));
vi.mock("@/app/store/wps", () => ({ waveEventSubscribeSingle: vi.fn(() => () => {}) }));
vi.mock("@/app/store/wshrpcutil", () => ({ TabRpcClient: { wshRpcCall: vi.fn() } }));
vi.mock("@/app/store/wshclientapi", () => ({ RpcApi: { SetMetaCommand: vi.fn(), SetConfigCommand: vi.fn() } }));
vi.mock("@/app/store/client-model", () => ({ ClientModel: { getInstance: () => ({ clientAtom: null }) } }));

const Min = 60_000;
const now = Date.UTC(2026, 11, 30, 12, 0, 0);

const lead = (extra: Partial<AgentStateInfo> = {}): AgentStateInfo => ({
    blockid: "b1",
    version: 1,
    agent: "claude",
    agentname: "Claude Code",
    firstname: "Jules",
    state: "working",
    ...extra,
});
const sub = (ticket: number, title: string, minutes: number, extra: Partial<CompanionSubagent> = {}) =>
    ({
        id: `s${ticket}`,
        agentid: `a${ticket}`,
        description: `#${ticket} ${title}`,
        kind: "sf-build",
        background: true,
        state: "running",
        started: now - minutes * Min,
        ...extra,
    }) as CompanionSubagent;

const Payment = sub(214, "Payment by card", 18);
const Invoice = sub(209, "Tests of the invoice", 26, {
    waiting: true,
    jobs: [{ kind: "vitest", since: now - 4 * Min }],
});
const Pickup = sub(217, "Delivery to a pick-up point", 12);
const Rounding = sub(203, "Rounding of the prices", 30, { state: "failed", ended: now - 2 * Min });
const Export = sub(198, "Export of the orders", 50, { state: "done", ended: now - 9 * Min });
const Wishes = sub(201, "Shared wish lists", 70, { state: "stopped", ended: now - 31 * Min });

const viewOf = (subagents: CompanionSubagent[]): CompanionView =>
    ({
        blockid: "b1",
        version: 1,
        status: "live",
        agent: "claude",
        agentname: "Claude Code",
        subagents,
    }) as CompanionView;

const rowsOf = (subs: CompanionSubagent[], asking: string[] = []) =>
    agentsView(viewOf(subs), lead({ asking }), now).rows.filter((row) => !row.main);

function body(subs: CompanionSubagent[], asking: string[] = [], seeFinished = false): string {
    const view = viewOf(subs);
    const agents = agentsView(view, lead({ asking }), now);
    return renderToStaticMarkup(
        <AgentsBlockBody
            rows={agents.rows}
            view={view}
            marks={null}
            ended={finishedLabel(agents)}
            seeFinished={seeFinished}
            now={now}
        />
    );
}
const text = (html: string) => html.replace(/<[^>]*>/g, "|").replace(/\|+/g, "|");

afterEach(async () => {
    I18nModel.getInstance().setLanguageSetting("en");
    await I18nModel.getInstance().whenReady();
});

describe("an agent that waits for the developer, in the block (#3211)", () => {
    it("comes first, before the ones that wait on their own work, and says so in the waiting colour", () => {
        const subs = [Payment, Invoice, Pickup];
        expect(rowsOf(subs).map((row) => row.id)).toEqual(["s209", "s217", "s214"]);
        expect(rowsOf(subs, ["a217"]).map((row) => [row.id, row.state])).toEqual([
            ["s217", "waiting"],
            ["s209", "running"],
            ["s214", "running"],
        ]);
        const [first, second] = body(subs, ["a217"]).split('data-testid="companion-subagent"').slice(1);
        expect(first).toContain("#217");
        expect(first).toContain('data-state="waiting">waits for you<');
        expect(second).not.toContain("waits for you");
    });

    it("says it over the work it waits for, and for one its files call quiet", () => {
        expect(rowsOf([Invoice], ["a209"])[0]).toMatchObject({ state: "waiting", waiting: false });
        expect(rowsOf([{ ...Payment, state: "quiet" as CompanionSubagent["state"] }], ["a214"])).toHaveLength(1);
    });

    it("brings the agents it stands under with it, and stays under them", () => {
        const parent = sub(230, "Catalogue", 40);
        const child = sub(231, "Page of the catalogue", 30, { parentid: "a230" });
        expect(rowsOf([Payment, Invoice, parent, child], ["a231"]).map((row) => [row.id, row.depth ?? 0])).toEqual([
            ["s230", 0],
            ["s231", 1],
            ["s209", 0],
            ["s214", 0],
        ]);
    });
});

describe("the agents that ended, in the block (#3211)", () => {
    it("are counted by how they ended", () => {
        const agents = agentsView(viewOf([Rounding, Export, Wishes, Payment]), lead(), now);
        expect(finishedLabel(agents)).toBe("1 finished · 1 stopped · 1 failed");
        expect(finishedLabel(agentsView(viewOf([Payment]), lead(), now))).toBe("");
    });

    it("say how long they ran and when they ended, the last to end first, a failure in its colour", async () => {
        I18nModel.getInstance().setLanguageSetting("fr");
        await I18nModel.getInstance().whenReady();
        const html = body([Export, Wishes, Rounding], [], true);
        const rows = html.split('data-testid="companion-subagent-finished"').slice(1);
        expect(rows.map((row) => /data-ended="(\w+)"/.exec(row)?.[1])).toEqual(["failed", "done", "stopped"]);
        expect(text(rows[0])).toContain("échec après 28 min · il y a 2 min");
        expect(text(rows[1])).toContain("terminé en 41 min · il y a 9 min");
        expect(text(rows[2])).toContain("arrêté après 39 min · il y a 31 min");
        expect(text(html)).toContain("1 terminé · 1 arrêté · 1 en échec");
    });

    it("keep a failure in the list however many ended since", () => {
        const later = Array.from({ length: MaxFinishedRows + 3 }, (_, i) =>
            sub(300 + i, "Done", 20, { state: "done", ended: now - i * 1000 })
        );
        const listed = finishedSubagents(viewOf([Rounding, ...later]));
        expect(listed).toHaveLength(MaxFinishedRows);
        expect(listed.at(-1).id).toBe("s203");
    });
});

describe("the block the message field asks for (#3211)", () => {
    let frames: (() => void)[] = [];
    let block: RunningComponent;
    let calls: string[] = [];
    let placed: () => void;

    const nextFrame = () => {
        const due = frames;
        frames = [];
        due.forEach((run) => run?.());
    };
    const blockElement = {
        scrollIntoView: () => calls.push("block"),
        querySelector: (selector: string) => ({ scrollIntoView: () => calls.push(selector) }),
        focus: () => calls.push("focus"),
        parentElement: {
            addEventListener: (name: string, run: () => void) => {
                placed = name === FlowPlacedEvent ? run : placed;
            },
            removeEventListener: () => (placed = null),
        },
    };
    const open = (subs: CompanionSubagent[], asking: string[] = []) => {
        block = runComponent(
            CompanionWork,
            { view: viewOf(subs), agentState: lead({ asking }), dir: "", now, showTasks: false },
            globalStore
        );
        block.one("companion-agents").props.ref.current = blockElement;
    };
    const ask = (id = "b1", section: "agents" | "context" = "agents") => {
        requestBlock(id, section);
        block.tree();
        nextFrame();
    };
    const drawn = () => {
        const { props } = block.one("companion-agents");
        const inner = block.one((element) => element.type === AgentsBlockBody).props;
        return {
            lit: props["data-lit"] != null,
            whole: props.uncapped,
            open: inner.seeFinished,
            see: inner.onSeeFinished,
        };
    };

    beforeEach(() => {
        vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
        frames = [];
        calls = [];
        vi.stubGlobal("requestAnimationFrame", (run: () => void) => frames.push(run));
        vi.stubGlobal("cancelAnimationFrame", (n: number) => delete frames[n - 1]);
        globalStore.set(m.seen as PrimitiveAtom<unknown>, null);
        vi.mocked(RpcApi.SetMetaCommand)
            .mockReset()
            .mockImplementation(async (_client, data) => {
                expect(data.oref).toBe("block:b1");
                globalStore.set(m.seen as PrimitiveAtom<unknown>, data.meta[FailuresSeenMetaKey as keyof MetaType]);
            });
    });
    afterEach(() => {
        block.unmount();
        forgetBlockRequest();
        vi.useRealTimers();
        vi.unstubAllGlobals();
    });

    it("comes into view lit for a moment, with the keyboard on it, and forgets the request", () => {
        open([Payment]);
        expect(drawn()).toMatchObject({ lit: false, open: false });
        ask();
        expect(calls[0]).toBe("block");
        expect(calls).toContain("focus");
        expect(globalStore.get(blockRequestAtom)).toBeNull();
        expect(drawn()).toMatchObject({ lit: true, whole: false, open: false });
        vi.runAllTimers();
        expect(drawn().lit).toBe(false);
        expect(RpcApi.SetMetaCommand).not.toHaveBeenCalled();
    });

    it("stays where it is for another terminal's request, or one for the Context block", () => {
        open([Payment, Rounding]);
        ask("b2");
        ask("b1", "context");
        expect(calls).toEqual([]);
        expect(drawn()).toMatchObject({ lit: false, open: false });
    });

    it("shows the one that waits for the developer last, over a failure, and again once the flow placed its blocks", () => {
        open([Payment, Pickup, Rounding], ["a217"]);
        ask();
        block.tree();
        expect(calls.at(-1)).toContain('data-state="waiting"');
        expect(calls.at(-2)).toContain('data-ended="failed"');
        calls = [];
        placed();
        expect(calls[0]).toBe("block");
        expect(calls.at(-1)).toContain('data-state="waiting"');
    });

    it("opens on a failure that was not seen, whole, and it is seen from then on", () => {
        open([Payment, Rounding, Export]);
        ask();
        expect(drawn()).toMatchObject({ open: true, whole: true });
        expect(globalStore.get(m.seen as PrimitiveAtom<unknown>)).toEqual({ s203: Rounding.ended });
        block.unmount();
        open([Payment, Rounding, Export]);
        ask();
        expect(drawn()).toMatchObject({ lit: true, open: false, whole: false });
        expect(RpcApi.SetMetaCommand).toHaveBeenCalledTimes(1);
    });

    it("answers though what was seen could not be kept", async () => {
        vi.mocked(RpcApi.SetMetaCommand).mockImplementation(() => {
            throw new Error("no connection");
        });
        const log = vi.spyOn(console, "log").mockImplementation(() => {});
        open([Rounding]);
        ask();
        expect(drawn()).toMatchObject({ lit: true, open: true });
        expect(calls).toContain("focus");
        await vi.waitFor(() => expect(log).toHaveBeenCalled(), { timeout: 30000 });
        log.mockRestore();
    });

    it("counts the failures as seen when the developer opens their list, never by showing the block", () => {
        open([Payment, Rounding]);
        block.tree();
        expect(RpcApi.SetMetaCommand).not.toHaveBeenCalled();
        drawn().see();
        expect(drawn()).toMatchObject({ open: true, whole: false });
        expect(globalStore.get(m.seen as PrimitiveAtom<unknown>)).toEqual({ s203: Rounding.ended });
        drawn().see();
        expect(drawn().open).toBe(false);
        expect(RpcApi.SetMetaCommand).toHaveBeenCalledTimes(1);
    });
});
