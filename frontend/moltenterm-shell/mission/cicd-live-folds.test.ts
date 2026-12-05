// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The folds of the CI/CD panel's live blocks (#2747): open by default, kept in the settings by block, the same in every view and
// after a restart, as the Integration panel's folds are (reviews-order-store.test.ts).

import { globalStore } from "@/app/store/jotaiStore";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// The settings as wavesrv holds them: a write lands in settings.json and comes back to every page as the full config.
const backend = vi.hoisted(() => ({
    writes: [] as Record<string, unknown>[],
    fail: false,
}));

vi.mock("@/app/store/global", async () => {
    const { atom } = await import("jotai");
    const fullConfigAtom = atom(null);
    const settingsAtom = atom((get) => (get(fullConfigAtom) as any)?.settings ?? {});
    const keyAtoms = new Map<string, any>();
    return {
        atoms: { fullConfigAtom, settingsAtom },
        getSettingsKeyAtom: (key: string) => {
            if (!keyAtoms.has(key)) {
                keyAtoms.set(
                    key,
                    atom((get) => (get(settingsAtom) as any)[key])
                );
            }
            return keyAtoms.get(key);
        },
    };
});
vi.mock("@/app/store/wshrpcutil", () => ({ TabRpcClient: {} }));
vi.mock("@/app/store/wshclientapi", () => ({
    RpcApi: {
        SetConfigCommand: async (_client: unknown, data: Record<string, unknown>) => {
            if (backend.fail) {
                throw new Error("no backend");
            }
            backend.writes.push(data);
            publish({ ...settings(), ...data });
        },
    },
}));

import { atoms } from "@/app/store/global";
import { blockOpen, CicdLiveFolds, CicdLiveFoldsKey } from "./cicd-live-folds";

function settings(): Record<string, unknown> {
    return (globalStore.get(atoms.fullConfigAtom) as any)?.settings ?? {};
}

// What every page receives when the settings change, its own write included.
function publish(next: Record<string, unknown>) {
    globalStore.set(atoms.fullConfigAtom as any, { settings: next });
}

async function flush() {
    for (let i = 0; i < 5; i++) {
        await Promise.resolve();
    }
}

const opened = (dir: string, id: "running" | "waiting" | "recent") =>
    blockOpen(globalStore.get(CicdLiveFolds.getInstance().foldsAtom), dir, id);

describe("the folds of the live blocks (#2747)", () => {
    beforeEach(() => {
        backend.writes = [];
        backend.fail = false;
        publish({});
    });

    afterEach(() => {
        CicdLiveFolds.resetInstance();
    });

    it("is the setting the schema declares", () => {
        expect(CicdLiveFoldsKey).toBe("moltenterm:cicdfolds");
    });

    it("has every block open until the developer folds one", () => {
        for (const id of ["running", "waiting", "recent"] as const) {
            expect(opened("/p", id)).toBe(true);
        }
        expect(blockOpen(undefined, "/p", "running")).toBe(true);
    });

    it("lists a folded block as false, and drops it from the setting once it is open again", async () => {
        const folds = CicdLiveFolds.getInstance();
        folds.set("recent", false);
        await flush();
        expect(backend.writes).toContainEqual({ [CicdLiveFoldsKey]: { recent: false } });
        folds.set("running", false);
        await flush();
        expect(settings()[CicdLiveFoldsKey]).toEqual({ recent: false, running: false });
        folds.set("recent", true);
        await flush();
        expect(settings()[CicdLiveFoldsKey]).toEqual({ running: false });
        folds.set("running", true);
        await flush();
        expect(settings()[CicdLiveFoldsKey]).toEqual({});
    });

    it("shows the fold at once, for every project, and keeps it for a new page", async () => {
        const folds = CicdLiveFolds.getInstance();
        folds.set("waiting", false);
        expect(opened("/p", "waiting")).toBe(false);
        expect(opened("/another/project", "waiting")).toBe(false);
        expect(opened("/p", "running")).toBe(true);
        await flush();
        CicdLiveFolds.resetInstance();
        expect(opened("/p", "waiting")).toBe(false);
        expect(opened("/p", "recent")).toBe(true);
    });

    it("keeps the fold after a restart: the settings are read again from settings.json", async () => {
        CicdLiveFolds.getInstance().set("running", false);
        await flush();
        const saved = settings();
        CicdLiveFolds.resetInstance();
        globalStore.set(atoms.fullConfigAtom as any, null);
        publish(saved);
        expect(opened("/p", "running")).toBe(false);
    });

    it("shows another view's fold live", () => {
        expect(opened("/p", "recent")).toBe(true);
        publish({ [CicdLiveFoldsKey]: { recent: false } });
        expect(opened("/p", "recent")).toBe(false);
        publish({});
        expect(opened("/p", "recent")).toBe(true);
    });

    it("keeps the fold on the page when it cannot be saved", async () => {
        backend.fail = true;
        const log = vi.spyOn(console, "log").mockImplementation(() => {});
        CicdLiveFolds.getInstance().set("recent", false);
        await flush();
        expect(opened("/p", "recent")).toBe(false);
        expect(log).toHaveBeenCalled();
        log.mockRestore();
    });

    it("opens a block for this page only when the panel shows a run in it, the developer's fold unchanged", async () => {
        publish({ [CicdLiveFoldsKey]: { running: false } });
        const folds = CicdLiveFolds.getInstance();
        folds.openForNow("/p", "running");
        expect(opened("/p", "running")).toBe(true);
        expect(opened("/q", "running")).toBe(false);
        expect(backend.writes).toEqual([]);
        // The developer's own fold wins again, on this page too.
        folds.set("running", false);
        expect(opened("/p", "running")).toBe(false);
        await flush();
    });
});
