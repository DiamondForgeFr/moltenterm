// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// What a page that turns private asks to be erased of its traces (#2727): the window names its panel and the sites it
// showed, main answers with counts. The three stores are fakes that record what they were asked, so "erased" is read from
// the calls and "refused" from their absence.

import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

const Mocks = vi.hoisted(() => ({
    handlers: new Map<string, (...args: any[]) => any>(),
    thumbs: vi.fn(async (_blockId: string) => 2),
    icons: vi.fn(async (_origins: string[]) => 3),
    downloads: vi.fn((_blockId: string) => 1),
}));

vi.mock("./moltenterm-privileged-ipc", () => ({
    handleAppIpc: (channel: string, handler: (...args: any[]) => any) => Mocks.handlers.set(channel, handler),
}));
vi.mock("./moltenterm-carpet-thumbs", () => ({ removeCarpetThumbsOfBlock: Mocks.thumbs }));
vi.mock("./moltenterm-favicons", () => ({ dropFaviconsOfOrigins: Mocks.icons }));
vi.mock("./moltenterm-downloads", () => ({ forgetDownloadPagesOfBlock: Mocks.downloads }));

import { erasePanelTraces, installMoltentermPrivateErase, PrivateEraseChannel } from "./moltenterm-private-erase";

const Event = { sender: { id: 1 } };
const Nothing = { ok: false, carpet: 0, icons: 0, downloads: 0 };

function ask(blockId: unknown, request: unknown): Promise<any> {
    return Mocks.handlers.get(PrivateEraseChannel)(Event, blockId, request);
}

beforeAll(() => {
    installMoltentermPrivateErase();
});

beforeEach(() => {
    Mocks.thumbs.mockClear();
    Mocks.icons.mockClear();
    Mocks.downloads.mockClear();
});

describe("erasing the traces of a panel that turned private (#2727)", () => {
    it("drops the panel's 360 previews, the icons of the origins it showed and its downloads' page addresses", async () => {
        const answer = await ask("block-1", {
            origins: ["https://app.invented.example", "https://cdn.invented.example"],
        });
        expect(answer).toEqual({ ok: true, carpet: 2, icons: 3, downloads: 1 });
        expect(Mocks.thumbs).toHaveBeenCalledWith("block-1");
        expect(Mocks.icons).toHaveBeenCalledWith(["https://app.invented.example", "https://cdn.invented.example"]);
        expect(Mocks.downloads).toHaveBeenCalledWith("block-1");
    });

    it("works with no origin: the previews and the download addresses still go", async () => {
        expect(await erasePanelTraces("block-2", [])).toEqual({ ok: true, carpet: 2, icons: 3, downloads: 1 });
        expect(Mocks.icons).toHaveBeenCalledWith([]);
    });

    it("refuses what is not a request, erasing nothing", async () => {
        const bad: [unknown, unknown][] = [
            ["", { origins: [] }],
            [42, { origins: [] }],
            ["block-3", null],
            ["block-3", "origins"],
            ["block-3", {}],
            ["block-3", { origins: "https://a.invented.example" }],
        ];
        for (const [blockId, request] of bad) {
            expect(await ask(blockId, request)).toEqual(Nothing);
        }
        expect(Mocks.thumbs).not.toHaveBeenCalled();
        expect(Mocks.icons).not.toHaveBeenCalled();
        expect(Mocks.downloads).not.toHaveBeenCalled();
    });

    it("keeps only text origins, and at most 32 of them", async () => {
        const many = Array.from({ length: 40 }, (_, i) => `https://s${i}.invented.example`);
        await ask("block-5", { origins: [1, null, "", ...many] });
        const origins = Mocks.icons.mock.calls[0][0];
        expect(origins).toHaveLength(32);
        expect(origins.every((o) => typeof o === "string" && o !== "")).toBe(true);
    });

    it("logs nothing, whatever the origins", async () => {
        const log = vi.spyOn(console, "log").mockImplementation(() => {});
        await ask("block-4", { origins: ["https://app.invented.example"] });
        expect(log).not.toHaveBeenCalled();
        log.mockRestore();
    });
});
