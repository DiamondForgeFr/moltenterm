// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// What the Resources block says (FR-SHELL-162, #2769), from one reading of the computer, in each state the validated mockup
// draws: room for agents but not for their tests, the ceiling on a loaded computer, a calm one with nothing held, and a
// system that tells too little. The words are the real dictionaries' (English and French); nothing waits for a clock.

import { describe, expect, it } from "vitest";
import type { AgentStatesData, ResourcesView, SlotFreeResult } from "../agent-state-model";
import { OtherWorkspace, ThisWorkspace } from "./companion-holds-fixture";
import {
    busyReading,
    calmReading,
    freedReading,
    idleElsewhereReading,
    IdleElsewhereStates,
    idleReading,
    IdleStates,
    loadedReading,
    setBy,
    smallReading,
    unknownReading,
} from "./companion-resources-fixture";
import {
    agentTargets,
    elsewhereNames,
    freeTheSlot,
    idleAgentNames,
    MaxAgentDots,
    NarrowWidthPx,
    nextToStart,
    resourcesBlock,
    resourcesReckoning,
    resourcesSentence,
    resourcesWarning,
    resourcesWords,
    sameTargets,
    type ResourcesOptions,
} from "./companion-resources-model";

const Now = 1_760_000_000_000;

// French sets a no-break space before a colon and a semicolon; the words below are read with plain spaces.
const plain = (text: string) => text.replace(/\s/g, " ");

const busy = () => busyReading(Now);
const loaded = () => loadedReading(Now);
const calm = () => calmReading(Now);
const unknown = () => unknownReading(Now);

const options = (more: Partial<ResourcesOptions> = {}): ResourcesOptions => ({
    locale: "en",
    now: Now,
    narrow: false,
    elsewhere: new Set(["rémy"]),
    ...more,
});

const say = (view: ResourcesView, locale = "en") => {
    const s = resourcesSentence(view, resourcesWords(locale));
    return `${s.lead ? `${s.lead} ` : ""}${s.strong}${s.tail}`;
};

describe("the sentence: how many more agents can be launched, and why", () => {
    it("says there is room for agents but their tests wait, when every slot is taken", () => {
        expect(say(busy())).toBe(
            "You can launch 2 more agents. Their tests will wait their turn: the 2 heavy-work slots are taken, 1 queued."
        );
        expect(say(busy(), "fr")).toBe(
            "Vous pouvez lancer encore 2 agents. Leurs tests attendront leur tour : les 2 places de travail lourd sont prises, 1 en file."
        );
    });

    it("leaves out the queue when nobody waits", () => {
        const view = busy();
        view.slots.queued = [];
        expect(say(view)).toBe(
            "You can launch 2 more agents. Their tests will wait their turn: the 2 heavy-work slots are taken."
        );
    });

    it("says how many heavy runs can start right away when nothing is held", () => {
        expect(say(calm())).toBe("You can launch 4 more agents; 2 heavy runs can start right away.");
        expect(say(calm(), "fr")).toBe(
            "Vous pouvez lancer encore 4 agents ; 2 travaux lourds peuvent démarrer tout de suite."
        );
        const one = calm();
        one.slots.inuse = 1;
        one.agents.available = 1;
        expect(say(one)).toBe("You can launch 1 more agent; 1 heavy run can start right away.");
    });

    it("says not to launch another one at the ceiling, and a load alone adds nothing to it (#3066)", () => {
        const view = loaded();
        expect(say(view)).toBe("Do not launch another one for now: 6 agents of 6.");
        expect(say(view, "fr")).toBe("N'en lancez pas d'autre pour l'instant : 6 agents sur 6.");
        const full = loaded();
        full.machine.loaded = false;
        full.slots.open = true;
        expect(say(full)).toBe("Do not launch another one for now: 6 agents of 6.");
    });

    it("adds the computer's state to the ceiling only when it is a real risk", () => {
        const view = loaded();
        view.agents = { ...view.agents, reason: "machinebusy", cause: "load" };
        expect(say(view)).toBe(
            "Do not launch another one for now: 6 agents of 6, and this computer is heavily loaded."
        );
        expect(plain(say(view, "fr"))).toBe(
            "N'en lancez pas d'autre pour l'instant : 6 agents sur 6, et cet ordinateur est très chargé."
        );
    });

    it("says why a computer at risk takes no more agents when the agents are not at their ceiling", () => {
        const view = loaded();
        view.agents = { ...view.agents, working: 3, reason: "machinebusy", cause: "load" };
        expect(say(view)).toBe("Do not launch another one for now: this computer is heavily loaded.");
        const memory = loaded();
        memory.machine = { ...memory.machine, loaded: false, pressure: "critical" };
        memory.agents = { ...memory.agents, working: 3, reason: "machinebusy", cause: "memory" };
        expect(say(memory)).toBe("Do not launch another one for now: this computer is short of memory.");
        const other = loaded();
        other.agents = { ...other.agents, working: 3, reason: "machinebusy" };
        expect(say(other)).toBe("Do not launch another one for now: this computer is busy.");
    });

    it("says nothing of the computer's state when only a memory warning or a load is there", () => {
        const warn = calm();
        warn.machine = { ...warn.machine, pressure: "warn" };
        expect(say(warn)).toBe("You can launch 4 more agents; 2 heavy runs can start right away.");
        const load = loaded();
        load.agents = { ...load.agents, working: 3, available: 3, reason: undefined };
        expect(say(load)).toContain("You can launch 3 more agents");
    });

    it("says the safe default when the reading is unknown, without guessing a size", () => {
        expect(say(unknown())).toBe(
            "This computer could not be read: the safe default applies, 1 heavy run at a time and 3 agents at most."
        );
        expect(say(unknown(), "fr")).toBe(
            "Cet ordinateur n'a pas pu être lu : le choix prudent s'applique, 1 travail lourd à la fois et 3 agents au plus."
        );
    });
});

describe("the line of the block", () => {
    it("counts the slots in use over the ceiling, with a tag for the runs outside the queue", () => {
        const block = resourcesBlock(busy(), options());
        expect(block.count).toBe("2 / 2");
        expect(block.tag).toEqual({ text: "+1 unqueued", tone: "warning" });
        expect(resourcesBlock(busy(), options({ locale: "fr" })).tag.text).toBe("+1 hors file");
    });

    it("tags a loaded computer first, and a calm one with nothing outside the queue has no tag", () => {
        expect(resourcesBlock(loaded(), options()).tag).toEqual({ text: "loaded", tone: "warning" });
        expect(resourcesBlock(calm(), options()).tag).toBeNull();
        expect(resourcesBlock(calm(), options()).count).toBe("0 / 2");
    });

    it("drops the tag first when the block is narrow, and keeps its name and its count", () => {
        const narrow = resourcesBlock(busy(), options({ narrow: true }));
        expect(narrow.tag).toBeNull();
        expect(narrow.count).toBe("2 / 2");
        expect(resourcesBlock(loaded(), options({ narrow: true })).tag).toBeNull();
        expect(NarrowWidthPx).toBeLessThan(560);
        expect(NarrowWidthPx).toBeGreaterThan(320);
    });
});

describe("the summary and the warning", () => {
    it("is one line of what this computer is", () => {
        expect(resourcesBlock(busy(), options()).summary).toBe(
            "This computer · 10 cores · 64 GB · load 0.9 per core · memory normal"
        );
        expect(resourcesBlock(busy(), options({ locale: "fr" })).summary).toBe(
            "Cet ordinateur · 10 cœurs · 64 Go · charge 0,9 par cœur · mémoire normale"
        );
        expect(resourcesBlock(loaded(), options()).summary).toBe(
            "This computer · 10 cores · 64 GB · load 2.3 per core · memory normal"
        );
    });

    it("says an unknown value in words, never a guess", () => {
        const view = unknown();
        expect(resourcesBlock(view, options()).summary).toBe(
            "This computer · 4 cores · load unknown · memory: unknown"
        );
        expect(resourcesBlock(view, options({ locale: "fr" })).summary).toBe(
            "Cet ordinateur · 4 cœurs · charge inconnue · mémoire : inconnue"
        );
        const tight = busy();
        tight.machine.pressure = "warn";
        expect(resourcesBlock(tight, options()).summary).toContain("memory tight");
        tight.machine.pressure = "critical";
        expect(resourcesBlock(tight, options()).summary).toContain("memory almost full");
    });

    it("warns, compactly, when the computer is loaded: no heavy run starts beside another, nothing is stopped", () => {
        expect(resourcesBlock(loaded(), options()).warning).toBe(
            "This computer is loaded (2.3 per core): no heavy run starts beside another until it calms down. Nothing is stopped."
        );
        expect(resourcesBlock(loaded(), options({ locale: "fr" })).warning).toBe(
            "Cet ordinateur est chargé (2,3 par cœur) : aucun travail lourd ne démarre à côté d'un autre avant qu'il se calme. Rien n'est arrêté."
        );
        expect(resourcesBlock(busy(), options()).warning).toBeNull();
        expect(resourcesBlock(calm(), options()).warning).toBeNull();
    });

    it("says why when it is memory that is short, and when no reason is given", () => {
        const w = resourcesWords("en");
        const memory = busy();
        memory.slots.open = false;
        memory.machine.pressure = "critical";
        expect(resourcesWarning(memory, w)).toContain("short of memory");
        const warnWithRoom = busy();
        warnWithRoom.machine.pressure = "warn";
        expect(resourcesWarning(warnWithRoom, w)).toBeNull();
        const other = busy();
        other.slots.open = false;
        expect(resourcesWarning(other, w)).toContain("This computer is busy");
        const noLoad = loaded();
        delete noLoad.machine.percore;
        expect(resourcesWarning(noLoad, w)).toBe(
            "This computer is loaded: no heavy run starts beside another until it calms down. Nothing is stopped."
        );
    });
});

describe("the meters", () => {
    const cpu = (view: ResourcesView, more: Partial<ResourcesOptions> = {}) =>
        resourcesBlock(view, options(more)).meters.find((m) => m.id === "cpu");
    const mem = (view: ResourcesView) => resourcesBlock(view, options()).meters.find((m) => m.id === "mem");
    const total = (meter: { parts: { value: number }[] }) => meter.parts.reduce((a, p) => a + p.value, 0);

    it("shares the processor between the heavy work, the runs outside the queue, the developer's apps and what is free", () => {
        const meter = cpu(busy());
        expect(meter.parts.map((p) => p.id)).toEqual(["heavy", "unqueued", "other", "free"]);
        expect(meter.parts.map((p) => p.legend)).toEqual([
            "heavy work 5.6",
            "unqueued 1.6",
            "you and your apps 1.1",
            "free 1.7",
        ]);
        expect(meter.summary).toBe("8.3 cores of 10");
        expect(meter.total).toBe(10);
    });

    it("adds the parts up to the whole", () => {
        for (const view of [busy(), loaded(), calm()]) {
            expect(total(cpu(view)), "cpu").toBeCloseTo(10, 9);
            expect(total(mem(view)), "mem").toBeCloseTo(64, 9);
        }
    });

    it("marks the heavy work's ceiling at the cores and the memory kept out of the reserve", () => {
        const c = cpu(busy());
        expect(c.markAt).toBe(7);
        expect(c.markTip).toBe("Heavy-work ceiling: 7 cores of 10");
        const m = mem(busy());
        expect(m.markAt).toBeCloseTo(51.2, 6);
        expect(m.markTip).toBe("Ceiling: 51.2 GB of 64");
        expect(cpu(busy(), { locale: "fr" }).markTip).toBe("Plafond du travail lourd : 7 cœurs sur 10");
    });

    it("names every part in the track's label, and the ceiling", () => {
        expect(cpu(busy()).label).toBe(
            "Processor: heavy work 5.6, unqueued 1.6, you and your apps 1.1, free 1.7; Heavy-work ceiling: 7 cores of 10"
        );
        expect(mem(busy()).label).toContain("agents 8.4 GB, heavy work 5.1 GB, your apps 21.6 GB, free 28.9 GB");
    });

    it("takes the heavy runs' memory out of the agents' trees, which hold them", () => {
        const meter = mem(busy());
        expect(meter.parts.map((p) => [p.id, Math.round(p.value * 10) / 10])).toEqual([
            ["agents", 8.4],
            ["heavy", 5.1],
            ["other", 21.6],
            ["free", 28.9],
        ]);
        expect(meter.summary).toBe("35.1 GB of 64");
    });

    it("says the processor is all taken, and how many tasks wait for it, on a loaded computer", () => {
        const meter = cpu(loaded());
        expect(meter.summary).toBe("all taken · 23 waiting for the processor");
        expect(meter.parts.find((p) => p.id === "free").legend).toBe("free 0.0");
        expect(cpu(loaded(), { locale: "fr" }).summary).toBe("tout pris · 23 en attente du processeur");
    });

    it("leaves out a part that would read 0.0, but not what is free", () => {
        const meter = cpu(calm());
        expect(meter.parts.map((p) => p.id)).toEqual(["other", "free"]);
        expect(meter.summary).toBe("1.4 cores of 10");
        expect(cpu(calm(), { locale: "fr" }).summary).toBe("1,4 cœur sur 10");
        expect(mem(calm()).parts.map((p) => p.id)).toEqual(["agents", "other", "free"]);
    });

    it("says what it does not know instead of guessing: no busy share, no memory in use", () => {
        const view = busy();
        delete view.machine.cpubusy;
        delete view.machine.memavailable;
        const c = cpu(view);
        expect(c.summary).toBe("busy share unknown");
        expect(c.parts.map((p) => p.id)).toEqual(["heavy", "unqueued"]);
        const m = mem(view);
        expect(m.summary).toBe("memory use unknown");
        expect(m.parts.map((p) => p.id)).toEqual(["agents", "heavy"]);
    });

    it("has no meter for what the system does not give, and no mark without a reserve", () => {
        const view = unknown();
        expect(resourcesBlock(view, options()).meters.map((m) => m.id)).toEqual(["cpu"]);
        expect(cpu(view).markAt).toBeCloseTo(2, 9);
        const none = busy();
        none.reserve = { cores: 0, mem: 0 };
        expect(cpu(none).markAt).toBeNull();
        expect(cpu(none).markTip).toBe("");
        expect(cpu(none).label).not.toContain("ceiling");
        expect(mem(none).markAt).toBeNull();
    });

    it("never lets a part pass the whole, whatever the process tables said", () => {
        const view = busy();
        view.slots.holders[0].cores = 40;
        const meter = cpu(view);
        expect(total(meter)).toBeLessThanOrEqual(10 + 1e-9);
    });
});

describe("the heavy work's rows", () => {
    const rows = (view: ResourcesView, more: Partial<ResourcesOptions> = {}) =>
        resourcesBlock(view, options(more)).heavy;

    it("heads them with the slots in use, and lists the holders, the ones that wait and the ones outside the queue", () => {
        const heavy = rows(busy());
        expect(heavy.title).toBe("Heavy work");
        expect(heavy.count).toBe("2 slots of 2");
        expect(heavy.rows.map((r) => [r.kind, r.ticket, r.name, r.job])).toEqual([
            ["holder", 2758, "Hilda", "tests (vitest)"],
            ["queued", 2761, "Sven", "tests (Go)"],
            ["outside", 2770, "Ingrid", "frontend build"],
        ]);
    });

    it("shows a small test run for what it is, and counts it in no slot (#3178)", () => {
        const heavy = rows(smallReading(Now));
        expect(heavy.count).toBe("2 slots of 2");
        const small = heavy.rows.filter((r) => r.kind === "small" || r.kind === "smallwaits");
        expect(small.map((r) => [r.kind, r.name, r.meta])).toEqual([
            ["small", "Hilda", "small run, no slot taken · 1.1 cores · 0.4 GB · fix/2758-telemetry-flood"],
            ["smallwaits", "Sven", "small run, no slot taken · queued"],
        ]);
        expect(small[1].place).toEqual({ n: 1, suffix: "st" });
        expect(rows(smallReading(Now), { locale: "fr" }).rows[1].meta).toContain("petit test, sans place prise");
        const block = resourcesBlock(smallReading(Now), options());
        expect(block.count).toBe("2 / 2");
        expect(block.meters[0].parts[0].legend).toBe("heavy work 6.7");
    });

    it("counts the holders of another workspace's agents and names only this workspace's", () => {
        const heavy = rows(busy());
        expect(heavy.rows.some((r) => r.name === "Rémy")).toBe(false);
        expect(heavy.others).toBe("1 slot taken in another space");
        expect(rows(busy(), { locale: "fr" }).others).toBe("1 place prise dans un autre espace");
        const both = busy();
        both.slots.holders.push({ id: "s3", agent: "Lou", kind: "tests" });
        expect(rows(both, { elsewhere: new Set(["rémy", "lou"]) }).others).toBe("2 slots taken in other spaces");
        expect(rows(both, { locale: "fr", elsewhere: new Set(["rémy", "lou"]) }).others).toBe(
            "2 places prises dans d'autres espaces"
        );
    });

    it("tells this workspace's holders from the others' by the workspace of their terminal, exactly", () => {
        const heavy = rows(busy(), { workspaceId: ThisWorkspace, elsewhere: new Set() });
        expect(heavy.rows.filter((r) => r.kind === "holder").map((r) => r.name)).toEqual(["Hilda"]);
        expect(heavy.others).toBe("1 slot taken in another space");
        // From the other workspace's window the same reading counts Hilda and names Rémy.
        const other = rows(busy(), { workspaceId: OtherWorkspace, elsewhere: new Set() });
        expect(other.rows.filter((r) => r.kind === "holder").map((r) => r.name)).toEqual(["Rémy"]);
        expect(other.others).toBe("1 slot taken in another space");
    });

    it("lets the workspace of a holder win over the first names, which only stand in for a holder with none", () => {
        const view = busy();
        // Hilda's name is said to belong to another workspace's agents, but her terminal is in this one.
        const named = rows(view, { workspaceId: ThisWorkspace, elsewhere: new Set(["hilda", "rémy"]) });
        expect(named.rows.filter((r) => r.kind === "holder").map((r) => r.name)).toEqual(["Hilda"]);
        // A holder in another workspace is counted whatever its agent's name says.
        view.slots.holders[0].workspaceid = OtherWorkspace;
        const counted = rows(view, { workspaceId: ThisWorkspace, elsewhere: new Set() });
        expect(counted.rows.filter((r) => r.kind === "holder")).toEqual([]);
        expect(counted.others).toBe("2 slots taken in other spaces");
        // A holder with no workspace is told by its agent's first name, as before.
        delete view.slots.holders[0].workspaceid;
        delete view.slots.holders[1].workspaceid;
        const fallback = rows(view, { workspaceId: ThisWorkspace, elsewhere: new Set(["rémy"]) });
        expect(fallback.rows.filter((r) => r.kind === "holder").map((r) => r.name)).toEqual(["Hilda"]);
        expect(fallback.others).toBe("1 slot taken in another space");
    });

    it("falls back on the first names too when the companion's own workspace is unknown", () => {
        const heavy = rows(busy(), { workspaceId: "", elsewhere: new Set(["rémy"]) });
        expect(heavy.rows.filter((r) => r.kind === "holder").map((r) => r.name)).toEqual(["Hilda"]);
        expect(heavy.others).toBe("1 slot taken in another space");
    });

    it("names a holder whose agent is not known to be elsewhere, and one without an agent at all", () => {
        const view = busy();
        view.slots.holders.push({ id: "s3", kind: "tests" });
        const heavy = rows(view, { elsewhere: new Set() });
        expect(heavy.others).toBeNull();
        expect(heavy.rows.filter((r) => r.kind === "holder").map((r) => r.name)).toEqual(["Hilda", "Rémy", ""]);
        expect(heavy.rows.find((r) => r.kind === "holder" && r.name === "").job).toBe("tests");
    });

    it("works out who is elsewhere from the agents' states: another workspace's, and none of this one's", () => {
        const state = (firstname: string, workspaceid: string) => ({
            blockid: firstname,
            firstname,
            workspaceid,
            version: 1,
        });
        const states = {
            states: {
                a: state("Hilda", "ws1"),
                b: state("Remy", "ws2"),
                c: state("Sven", "ws2"),
                d: state("Sven", "ws1"),
                e: state("", "ws2"),
            },
        } as unknown as AgentStatesData;
        expect([...elsewhereNames(states, "ws1")].sort()).toEqual(["remy"]);
        expect([...elsewhereNames(states, "")]).toEqual([]);
        expect([...elsewhereNames(null, "ws1")]).toEqual([]);
    });

    it("says what each row takes and since when, the ages written by time-format", () => {
        const [holder, queued, outside] = rows(busy()).rows;
        expect(holder.meta).toBe("2.9 cores · 1.8 GB · fix/2758-telemetry-flood");
        expect(holder.age).toBe("4 min");
        expect(queued.meta).toBe("queued");
        expect(queued.place).toEqual({ n: 1, suffix: "st" });
        expect(queued.age).toBe("for 2 min");
        expect(outside.meta).toBe("started without a slot · 1.6 cores · 0.9 GB");
        expect(outside.age).toBe("1 min");
        const [, frQueued] = rows(busy(), { locale: "fr" }).rows;
        expect(frQueued.meta).toBe("en file");
        expect(frQueued.place).toEqual({ n: 1, suffix: "er" });
        expect(frQueued.age).toBe("depuis 2 min");
    });

    it("drops the cores and the memory from the rows of a narrow block", () => {
        const [holder, , outside] = rows(busy(), { narrow: true }).rows;
        expect(holder.meta).toBe("fix/2758-telemetry-flood");
        expect(outside.meta).toBe("started without a slot");
    });

    it("lists the queue in order of place, with its ordinals in each language", () => {
        const view = busy();
        view.slots.queued = [
            { agent: "C", position: 3, since: Now },
            { agent: "A", position: 1, since: Now },
            { agent: "B", position: 2, since: Now },
        ];
        const queued = rows(view).rows.filter((r) => r.kind === "queued");
        expect(queued.map((r) => r.name)).toEqual(["A", "B", "C"]);
        expect(queued.map((r) => `${r.place.n}${r.place.suffix}`)).toEqual(["1st", "2nd", "3rd"]);
        const fr = rows(view, { locale: "fr" }).rows.filter((r) => r.kind === "queued");
        expect(fr.map((r) => `${r.place.n}${r.place.suffix}`)).toEqual(["1er", "2e", "3e"]);
    });

    it("says an empty list in words, and nothing when another workspace holds a slot", () => {
        expect(rows(calm()).empty).toBe("No heavy work running: the 2 slots are free.");
        expect(rows(calm(), { locale: "fr" }).empty).toBe("Aucun travail lourd en cours : les 2 places sont libres.");
        const elsewhereOnly = calm();
        elsewhereOnly.slots.inuse = 1;
        elsewhereOnly.slots.holders = [{ id: "s1", agent: "Rémy", kind: "vitest" }];
        const heavy = rows(elsewhereOnly);
        expect(heavy.empty).toBeNull();
        expect(heavy.others).toBe("1 slot taken in another space");
        expect(heavy.rows).toEqual([]);
    });

    it("words a job the window does not know as a command, and the browser tests by name", () => {
        const view = busy();
        view.slots.holders = [
            { id: "a", agent: "Hilda", kind: "e2e" },
            { id: "b", agent: "Hilda", kind: "somethingnew" },
            { id: "c", agent: "Hilda" },
        ];
        expect(
            rows(view)
                .rows.filter((r) => r.kind === "holder")
                .map((r) => r.job)
        ).toEqual(["browser tests", "a command", "a command"]);
    });

    it("keeps the row's full words as its tip, since its title is cut when it is long", () => {
        const [holder] = rows(busy()).rows;
        expect(holder.tip).toBe("#2758 · Hilda · tests (vitest) · fix/2758-telemetry-flood");
    });
});

describe("the agents' line and how it is worked out", () => {
    it("draws a mark per agent the computer takes, the ones at work first, and says how many more may start", () => {
        const { agents } = resourcesBlock(busy(), options());
        expect(agents.dots).toEqual(["running", "running", "running", "running", "draft", "draft"]);
        expect(agents.words).toBe("4 working of 6 possible");
        expect(agents.more).toBe("2 more");
        const fr = resourcesBlock(busy(), options({ locale: "fr" })).agents;
        expect(fr.words).toBe("4 au travail sur 6 possibles");
        expect(fr.more).toBe("2 de plus");
    });

    it("says nothing more at the ceiling, and never draws more marks than a row can hold", () => {
        const full = resourcesBlock(loaded(), options()).agents;
        expect(full.dots).toEqual(Array.from({ length: 6 }, () => "running"));
        expect(full.more).toBe("");
        const many = busy();
        many.agents = { ...many.agents, working: 30, max: 40, available: 0 };
        expect(resourcesBlock(many, options()).agents.dots).toHaveLength(MaxAgentDots);
        const over = busy();
        over.agents = { ...over.agents, working: 8, max: 6, available: 0 };
        expect(resourcesBlock(over, options()).agents.dots.filter((d) => d === "running")).toHaveLength(8);
    });

    it("works the budget out in words with this computer's numbers", () => {
        expect(resourcesReckoning(calm(), resourcesWords("en"))).toEqual([
            "10 cores, 3 kept for you: 7 for heavy work.",
            "A full test run would otherwise take every core: 2 slots of 3 cores each, and every heavy run has a lower priority than your apps.",
            "64 GB, 12.8 kept for you; an agent takes about 1.5 GB with its tools.",
            "An agent spends about a third of its time in tests and builds: 3 agents per slot, so 6.",
        ]);
        expect(resourcesReckoning(calm(), resourcesWords("fr"))[0]).toBe(
            "10 cœurs, dont 3 gardés pour vous : 7 pour le travail lourd."
        );
    });

    it("says the safe default in one line when the computer could not be read", () => {
        expect(resourcesReckoning(unknown(), resourcesWords("en"))).toEqual([
            "This computer could not be read, so MoltenTerm uses the safe default: 1 heavy-work slot and 3 agents at most.",
        ]);
    });
});

// What was learned of this computer's own agents, since when, and the numbers the developer set (#2773, FR-SHELL-161).
describe("how it is worked out says what was learned and what was set", () => {
    // 2 December 2026 at 09:00, local time, whatever the machine's zone: the day the words name.
    const Since = new Date(2026, 11, 2, 9, 0, 0).getTime();
    const learned = (): ResourcesView => {
        const view = calm();
        return {
            ...view,
            agents: {
                ...view.agents,
                permem: 2.2 * 1024 ** 3,
                permemfrom: "learned",
                permemsince: Since,
                perslot: 4,
                perslotfrom: "learned",
                perslotsince: Since,
                max: 8,
            },
        };
    };

    it("says the memory of an agent is learned from this computer's own agents, and since when", () => {
        const lines = resourcesReckoning(learned(), resourcesWords("en"));
        expect(lines[2]).toBe(
            "64 GB, 12.8 kept for you; an agent takes about 2.2 GB with its tools, learned from your own agents since 2 December."
        );
        const french = resourcesReckoning(learned(), resourcesWords("fr")).map(plain);
        expect(french[2]).toBe(
            "64 Go, dont 12,8 gardés pour vous ; un agent prend environ 2,2 Go avec ses outils, appris de vos propres agents depuis le 2 décembre."
        );
    });

    it("says the heavy-time share is learned, as a share of an agent's time, and since when", () => {
        const lines = resourcesReckoning(learned(), resourcesWords("en"));
        expect(lines[3]).toBe(
            "Your agents spend about 25% of their time in tests and builds, learned since 2 December: 4 agents per slot, so 8."
        );
    });

    it("says it is measured when the agents at work now were looked at, and keeps the default words otherwise", () => {
        const view = calm();
        view.agents = { ...view.agents, permemfrom: "measured" };
        expect(resourcesReckoning(view, resourcesWords("en"))[2]).toBe(
            "64 GB, 12.8 kept for you; an agent takes about 1.5 GB with its tools, measured on the agents at work now."
        );
        const older = calm();
        older.agents = { ...older.agents, permemfrom: undefined, perslotfrom: undefined };
        expect(resourcesReckoning(older, resourcesWords("en")).slice(2)).toEqual([
            "64 GB, 12.8 kept for you; an agent takes about 1.5 GB with its tools.",
            "An agent spends about a third of its time in tests and builds: 3 agents per slot, so 6.",
        ]);
    });

    it("adds one line for the numbers the developer set, with what automatic would give, and leaves it out when none", () => {
        expect(resourcesReckoning(calm(), resourcesWords("en"))).toHaveLength(4);
        const view = setBy(calm(), { slots: 4, reservecores: 5 });
        const lines = resourcesReckoning(view, resourcesWords("en"));
        expect(lines).toHaveLength(5);
        expect(lines[4]).toBe(
            "Set by you, which wins over the formula: 5 cores kept for you (auto: 3 cores), 4 slots (auto: 2 slots)."
        );
        expect(plain(resourcesReckoning(view, resourcesWords("fr"))[4])).toBe(
            "Réglé par vous, ce qui l'emporte sur le calcul : 5 cœurs gardés pour vous (auto : 3 cœurs), 4 places (auto : 2 places)."
        );
    });

    it("gives up the formula's agents line when the developer set the number of agents, and says the number", () => {
        const view = setBy(learned(), { agents: 9 });
        const lines = resourcesReckoning(view, resourcesWords("en"));
        expect(lines.some((line) => line.includes("agents per slot"))).toBe(false);
        expect(lines[lines.length - 1]).toBe(
            "Set by you, which wins over the formula: 9 agents at once (auto: 6 agents)."
        );
    });

    it("says the number set on a computer that could not be read too", () => {
        const view = setBy(unknown(), { agents: 2 });
        expect(resourcesReckoning(view, resourcesWords("en"))).toEqual([
            "This computer could not be read, so MoltenTerm uses the safe default: 1 heavy-work slot and 3 agents at most.",
            "Set by you, which wins over the formula: 2 agents at once (auto: 3 agents).",
        ]);
    });
});

describe("a volume short of space", () => {
    it("is told in a warning of the block, and only when the reading says it is short", () => {
        const view = calm();
        expect(resourcesBlock(view, options()).diskWarning).toBeNull();
        const short: ResourcesView = {
            ...view,
            disk: { data: { free: 3.2 * 1024 ** 3, total: 500 * 1024 ** 3 }, low: true },
        };
        expect(resourcesBlock(short, options()).diskWarning).toBe(
            "Only 3.2 GB are free where MoltenTerm keeps its data: builds and test runs may fail for want of disk space."
        );
        expect(plain(resourcesBlock(short, options({ locale: "fr" })).diskWarning)).toContain("Il ne reste que 3,2 Go");
        const unreadable: ResourcesView = { ...view, disk: { low: false } };
        expect(resourcesBlock(unreadable, options()).diskWarning).toBeNull();
        expect(resourcesBlock({ ...view, disk: undefined }, options()).diskWarning).toBeNull();
    });
});

// #3063 (FR-MC-058): a slot held without activity is shown, with how long and how many runs wait for it, whatever workspace holds
// it, and a command whose slot was freed is listed once, as still running without one.
describe("a slot that did nothing for long", () => {
    const idle = () => idleReading(Now);
    const freed = () => freedReading(Now);
    const rows = (view: ResourcesView, more: Partial<ResourcesOptions> = {}) =>
        resourcesBlock(view, options(more)).heavy.rows;
    const holderOf = (view: ResourcesView, more: Partial<ResourcesOptions> = {}) =>
        rows(view, more).find((r) => r.kind === "holder");

    it("says how long it did nothing, how many runs wait, and that its command is not stopped (AC-3, AC-4)", () => {
        const row = holderOf(idle(), { workspaceId: ThisWorkspace, elsewhere: new Set() });
        expect(row.idle.say).toBe("No activity for 22 min. It may be stuck, and 2 runs wait for its slot.");
        expect(row.idle.ask).toBe("Free this slot? Next to start: #421 Basile · tests (Go).");
        expect(row.idle.stays).toBe("The command is not stopped: it goes on without a slot.");
        expect(row.idle.goTo).toBe("Go to Clara");
        expect(row.id).toBe("s9");
        expect(row.agent).toBe("Clara");
        expect(row.age).toBe("47 min");
        expect(row.meta).toBe("0 cores · 0.3 GB · feature/418-export-csv");
    });

    it("says the same in French", () => {
        const row = holderOf(idle(), { locale: "fr", workspaceId: ThisWorkspace, elsewhere: new Set() });
        expect(plain(row.idle.say)).toBe(
            "Aucune activité depuis 22 min. Elle est peut-être bloquée, et 2 travaux attendent sa place."
        );
        expect(plain(row.idle.ask)).toBe("Libérer cette place ? Démarre ensuite : #421 Basile · tests (Go).");
        expect(row.idle.goTo).toBe("Aller à Clara");
    });

    it("counts one waiting run in the singular, and names none when nobody waits", () => {
        const one = idle();
        one.slots.queued = one.slots.queued.slice(0, 1);
        expect(holderOf(one).idle.say).toBe("No activity for 22 min. It may be stuck, and 1 run waits for its slot.");
        const none = idle();
        none.slots.queued = [];
        const row = holderOf(none);
        expect(row.idle.say).toBe("No activity for 22 min. It may be stuck.");
        expect(row.idle.ask).toBe("Free this slot?");
    });

    it("names no run that would not start when the slot is freed (AC-4)", () => {
        // The computer takes no new heavy run while it is busy, so Basile's tests would still wait.
        const closed = idle();
        closed.slots.max = closed.slots.ceiling = closed.slots.inuse = 2;
        closed.slots.open = false;
        closed.slots.holders.push({ id: "s11", agent: "Lou", kind: "tests", since: Now - 5 * 60_000 });
        expect(holderOf(closed, { workspaceId: ThisWorkspace }).idle.ask).toBe("Free this slot?");
        expect(nextToStart(closed)).toBeNull();
        // The other slot still works: freeing this one would leave the ceiling reached, so nothing starts either.
        const full = idle();
        full.slots.holders.push({ id: "s11", agent: "Lou", kind: "tests", since: Now - 5 * 60_000 });
        full.slots.inuse = 2;
        expect(nextToStart(full)).toBeNull();
        expect(nextToStart(idle()).ticket).toBe(421);
    });

    it("has no mark on a holder that works, nor on a run that waits", () => {
        const view = idle();
        delete view.slots.holders[0].idlesince;
        expect(rows(view).every((r) => r.idle == null)).toBe(true);
        expect(resourcesBlock(view, options()).tag).toBeNull();
    });

    it("tags the line with the number of idle slots, and drops the tag when the block is narrow (AC-3)", () => {
        expect(resourcesBlock(idle(), options()).tag).toEqual({ text: "1 idle slot", tone: "warning" });
        expect(resourcesBlock(idle(), options({ locale: "fr" })).tag.text).toBe("1 place inactive");
        expect(resourcesBlock(idle(), options({ narrow: true })).tag).toBeNull();
        const two = idle();
        two.slots.holders.push({
            id: "s12",
            agent: "Lou",
            kind: "tests",
            since: Now - 50 * 60_000,
            idlesince: Now - 20 * 60_000,
        });
        expect(resourcesBlock(two, options()).tag.text).toBe("2 idle slots");
    });

    it("tags the line with the idle slots before a loaded computer: it is the one thing to act on", () => {
        const view = idle();
        view.machine = { ...view.machine, loaded: true };
        expect(resourcesBlock(view, options()).tag.text).toBe("1 idle slot");
    });

    it("names an idle slot of another workspace, which a slot that works there is not (AC-3)", () => {
        const view = idleElsewhereReading(Now);
        const named = rows(view, { workspaceId: ThisWorkspace, elsewhere: new Set(["clara"]) });
        expect(named.filter((r) => r.kind === "holder").map((r) => [r.name, r.idle != null])).toEqual([
            ["Clara", true],
        ]);
        expect(
            resourcesBlock(view, options({ workspaceId: ThisWorkspace, elsewhere: new Set(["clara"]) })).heavy.others
        ).toBeNull();
        const works = idleElsewhereReading(Now);
        delete works.slots.holders[0].idlesince;
        const counted = resourcesBlock(
            works,
            options({ workspaceId: ThisWorkspace, elsewhere: new Set(["clara"]) })
        ).heavy;
        expect(counted.rows.filter((r) => r.kind === "holder")).toEqual([]);
        expect(counted.others).toBe("1 slot taken in another space");
    });

    it("finds the terminals of the agents whose slot is idle, by first name, and only those (AC-3)", () => {
        expect(idleAgentNames(idle())).toEqual(["clara"]);
        expect(idleAgentNames(calm())).toEqual([]);
        expect(agentTargets(IdleStates, ["clara"])).toEqual({
            clara: { workspaceid: ThisWorkspace, tabid: "tab-clara", blockid: "clara" },
        });
        expect(agentTargets(IdleElsewhereStates, ["clara"]).clara.workspaceid).toBe(OtherWorkspace);
        expect(agentTargets(IdleStates, ["nobody"])).toEqual({});
        expect(agentTargets(IdleStates, [])).toEqual({});
        expect(sameTargets(agentTargets(IdleStates, ["clara"]), agentTargets(IdleStates, ["clara"]))).toBe(true);
        expect(sameTargets(agentTargets(IdleStates, ["clara"]), {})).toBe(false);
    });

    it("lists a command whose slot was freed once, as still running without a slot, after the run that got the slot (AC-4)", () => {
        const list = rows(freed(), { workspaceId: ThisWorkspace, elsewhere: new Set() });
        expect(list.map((r) => [r.kind, r.ticket, r.name])).toEqual([
            ["holder", 421, "Basile"],
            ["queued", 425, "Sven"],
            ["freed", 418, "Clara"],
        ]);
        const row = list.find((r) => r.kind === "freed");
        expect(row.meta).toBe("still running without a slot · 0 cores · 0.3 GB");
        expect(row.age).toBe("48 min");
        expect(row.idle).toBeNull();
        expect(resourcesBlock(freed(), options()).heavy.count).toBe("1 slot of 1");
    });

    it("does not count a freed command as a run outside the queue, and says nothing idle once it is freed", () => {
        expect(resourcesBlock(freed(), options()).tag).toBeNull();
        const unqueued = freed();
        unqueued.slots.outside.push({ agent: "Ingrid", kind: "buildfrontend", since: Now - 60_000 });
        const block = resourcesBlock(unqueued, options());
        expect(block.tag).toEqual({ text: "+1 unqueued", tone: "warning" });
        expect(block.heavy.rows.map((r) => r.kind)).toEqual(["holder", "queued", "freed", "outside"]);
    });

    it("says the freed command in French", () => {
        const row = resourcesBlock(freed(), options({ locale: "fr" })).heavy.rows.find((r) => r.kind === "freed");
        expect(row.meta).toBe("tourne toujours sans place · 0 cœur · 0,3 Go");
    });

    it("says what came of the developer's click, and never throws: the row reads the block again whatever happened (AC-4)", async () => {
        const asked: string[] = [];
        const answers = async (answer: SlotFreeResult | Error) => {
            return await freeTheSlot(async (id) => {
                asked.push(id);
                if (answer instanceof Error) {
                    throw answer;
                }
                return answer;
            }, "s9");
        };
        expect(await answers({ freed: true })).toBe("");
        expect(await answers({ freed: false, reason: "gone" })).toBe("gone");
        expect(await answers({ freed: false, reason: "active" })).toBe("active");
        expect(await answers({ freed: false })).toBe("gone");
        expect(await answers(new Error("no route"))).toBe("error");
        expect(asked).toEqual(["s9", "s9", "s9", "s9", "s9"]);
    });

    it("keeps its words and its branch in a narrow block, and leaves out the numbers it drops", () => {
        const row = holderOf(idle(), { narrow: true, workspaceId: ThisWorkspace, elsewhere: new Set() });
        expect(row.meta).toBe("feature/418-export-csv");
        expect(row.idle.say).toContain("No activity for 22 min");
    });

    it("leaves no word undone, in either language, and names no system", () => {
        const system = /\b(?:mac|macos|os x|linux|windows|ubuntu|darwin|finder|explorer)\b/i;
        for (const locale of ["en", "fr"]) {
            for (const view of [idle(), idleElsewhereReading(Now), freed()]) {
                for (const narrow of [false, true]) {
                    const text = JSON.stringify(resourcesBlock(view, options({ locale, narrow })));
                    expect(text, locale).not.toMatch(/companion\.resources\./);
                    expect(text, locale).not.toMatch(system);
                }
            }
        }
    });
});

describe("what the words never say", () => {
    it("names no operating system, in either language, whatever the reading", () => {
        const system = /\b(?:mac|macos|os x|linux|windows|ubuntu|darwin|finder|explorer)\b/i;
        for (const locale of ["en", "fr"]) {
            for (const view of [busy(), loaded(), calm(), unknown()]) {
                const block = resourcesBlock(view, options({ locale }));
                expect(JSON.stringify(block), locale).not.toMatch(system);
                expect(JSON.stringify(resourcesReckoning(view, resourcesWords(locale))), locale).not.toMatch(system);
            }
        }
    });

    it("leaves no dictionary key undone: every word is text, never the key it was asked by", () => {
        for (const locale of ["en", "fr"]) {
            for (const view of [busy(), loaded(), calm(), unknown()]) {
                for (const narrow of [false, true]) {
                    const text = JSON.stringify(resourcesBlock(view, options({ locale, narrow })));
                    expect(text, locale).not.toMatch(/companion\.resources\./);
                }
            }
        }
    });
});
