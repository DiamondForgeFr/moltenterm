// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

import { globalStore } from "@/app/store/jotaiStore";
import { atom, PrimitiveAtom } from "jotai";
import { describe, expect, it, vi } from "vitest";

const Mocks = vi.hoisted(() => ({ setMeta: vi.fn(async () => {}), tabAtom: null as any }));

vi.mock("@/app/store/wshclientapi", () => ({ RpcApi: { SetMetaCommand: Mocks.setMeta } }));
vi.mock("@/app/store/wos", () => ({
    makeORef: (otype: string, oid: string) => `${otype}:${oid}`,
    getWaveObjectAtom: () => Mocks.tabAtom,
}));
vi.mock("@/app/store/wshrpcutil", () => ({ TabRpcClient: {} }));

import { readFileRequest, requestFile, ReviewFileMaxAgeMs, ReviewFileMetaKey, watchFileRequests } from "./review-file-request";

describe("a click on a file of the Validate window's Explanation (FR-REV-038 AC3)", () => {
    it("leaves the path in the tab's meta, which the Review tab's page reads", async () => {
        Mocks.setMeta.mockClear();
        await requestFile("tab-1", "src/export/logo.ts");
        const call = (Mocks.setMeta.mock.calls[0] as any[])[1];
        expect(call.oref).toBe("tab:tab-1");
        expect(call.meta[ReviewFileMetaKey].path).toBe("src/export/logo.ts");
        expect(typeof call.meta[ReviewFileMetaKey].at).toBe("number");
    });

    it("honours a fresh ask for a path only", () => {
        expect(readFileRequest({ at: 1000, path: "a.ts" }, 1000 + ReviewFileMaxAgeMs)).toEqual({ at: 1000, path: "a.ts" });
        expect(readFileRequest({ at: 1000, path: "a.ts" }, 1001 + ReviewFileMaxAgeMs)).toBeNull();
        expect(readFileRequest({ at: 1000, path: "" }, 1000)).toBeNull();
        expect(readFileRequest({ at: 1000 }, 1000)).toBeNull();
        expect(readFileRequest({ at: "now", path: "a.ts" }, 1000)).toBeNull();
        expect(readFileRequest(null, 1000)).toBeNull();
    });

    it("shows the file once per ask and clears it", async () => {
        Mocks.setMeta.mockClear();
        Mocks.tabAtom = atom({ meta: {} }) as PrimitiveAtom<any>;
        const show = vi.fn();
        const stop = watchFileRequests("tab-1", show);
        expect(show).not.toHaveBeenCalled();
        const ask = { at: Date.now(), path: "src/export/logo.ts" };
        globalStore.set(Mocks.tabAtom, { meta: { [ReviewFileMetaKey]: ask } });
        globalStore.set(Mocks.tabAtom, { meta: { [ReviewFileMetaKey]: ask, other: 1 } });
        await vi.waitFor(() => expect(show).toHaveBeenCalledTimes(1));
        expect(show).toHaveBeenCalledWith("src/export/logo.ts");
        expect((Mocks.setMeta.mock.calls[0] as any[])[1].meta[ReviewFileMetaKey]).toBeNull();
        stop();
    });

    it("ignores an ask with no tab", () => {
        const show = vi.fn();
        watchFileRequests("", show)();
        expect(show).not.toHaveBeenCalled();
    });
});
