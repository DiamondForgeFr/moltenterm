// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

import { describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
    expose: vi.fn(),
    invoke: vi.fn(async (..._args: any[]) => "trashed"),
    send: vi.fn(),
    on: vi.fn(),
}));
vi.mock("electron", () => ({
    contextBridge: { exposeInMainWorld: mocks.expose },
    ipcRenderer: { invoke: mocks.invoke, send: mocks.send, on: mocks.on },
    webUtils: {},
}));

import "./preload";

describe("file trash preload", () => {
    it("asks the main process on its own channel, with the path alone, and sends no event", async () => {
        const api = mocks.expose.mock.calls.find(([name]) => name === "api")?.[1];
        expect(api).toBeTruthy();
        expect(await api.trashItem("/tmp/sample.md")).toBe("trashed");
        expect(mocks.invoke).toHaveBeenCalledExactlyOnceWith("moltenterm-trash-item", "/tmp/sample.md");
        expect(mocks.send).not.toHaveBeenCalled();
    });

    it("exposes no other way to trash a file, and no call that deletes or unlinks one", () => {
        const api = mocks.expose.mock.calls.find(([name]) => name === "api")?.[1];
        expect(Object.keys(api).filter((name) => /trash/i.test(name))).toEqual(["trashItem"]);
        expect(
            Object.keys(api).filter((name) =>
                /^(unlink|rm|rmdir|removeFile|deleteFile|deletePath|removeItem|deleteItem|removePath)$/i.test(name)
            )
        ).toEqual([]);
    });
});
