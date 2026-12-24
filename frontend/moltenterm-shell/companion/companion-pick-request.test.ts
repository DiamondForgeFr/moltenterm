// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// A request to pick the session is for the opening that asked for it (#3068): the companion answers it, and one it never
// answered does not open the list of a companion the developer opens for something else later.

import { globalStore } from "@/app/store/jotaiStore";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { toggleCompanion } from "./companion-open";
import {
    answerSessionPicker,
    forgetSessionPicker,
    requestSessionPicker,
    sessionPickRequestAtom,
} from "./companion-pick-request";

const m = vi.hoisted(() => ({ created: [] as unknown[] }));

vi.mock("@/app/store/global", () => ({
    createBlockSplitHorizontally: async (def: unknown) => {
        m.created.push(def);
    },
}));
vi.mock("@/app/store/keymodel", () => ({ uxCloseBlock: vi.fn() }));
vi.mock("@/app/store/tab-model", () => ({ getActiveTabModel: () => null }));
vi.mock("@/app/store/wos", () => ({
    getWaveObjectAtom: vi.fn(),
    makeORef: (type: string, id: string) => `${type}:${id}`,
}));
vi.mock("@/layout/index", () => ({ getLayoutModelForStaticTab: () => null }));
vi.mock("../term-copy/term-copy", () => ({ openFileInPreview: vi.fn() }));

beforeEach(() => {
    m.created.length = 0;
    forgetSessionPicker();
});

afterEach(() => {
    forgetSessionPicker();
});

describe("a request to pick the session", () => {
    it("is answered once by the companion that shows the terminal, and by no other request's answer", () => {
        requestSessionPicker("t1");
        const request = globalStore.get(sessionPickRequestAtom);
        expect(request.blockid).toBe("t1");
        answerSessionPicker({ blockid: "t1", at: 0 });
        expect(globalStore.get(sessionPickRequestAtom)).toBe(request);
        answerSessionPicker(request);
        expect(globalStore.get(sessionPickRequestAtom)).toBeNull();
    });

    it("stays for the opening that asked for it", async () => {
        requestSessionPicker("t1");
        await toggleCompanion("t1", true);
        expect(m.created).toHaveLength(1);
        expect(globalStore.get(sessionPickRequestAtom)?.blockid).toBe("t1");
    });

    it("expires at the next opening of a companion that is not its own, whichever terminal's", async () => {
        requestSessionPicker("t1");
        await toggleCompanion("t2");
        expect(globalStore.get(sessionPickRequestAtom)).toBeNull();
        requestSessionPicker("t1");
        await toggleCompanion("t1");
        expect(globalStore.get(sessionPickRequestAtom)).toBeNull();
        expect(m.created).toHaveLength(2);
    });
});
