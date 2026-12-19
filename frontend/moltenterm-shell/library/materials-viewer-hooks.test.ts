// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

import { beforeEach, describe, expect, it, vi } from "vitest";

const env = vi.hoisted(() => ({ fetch: vi.fn() }));
vi.mock("@/util/fetchutil", () => ({ fetch: env.fetch }));
vi.mock("@/util/endpoints", () => ({ getWebServerEndpoint: () => "http://127.0.0.1:12345" }));

import { readLocalText } from "./materials-viewer-hooks";

const answer = (body: string, status = 206) => new Response(new TextEncoder().encode(body), { status });

beforeEach(() => env.fetch.mockReset());

describe("reading a text file where it is (#3004)", () => {
    it("asks the backend's own address for the first bytes of the file, one more than it shows", async () => {
        env.fetch.mockResolvedValue(answer("hello"));
        const read = await readLocalText("/work/2969/fixtures.json", undefined, 100);
        expect(read).toEqual({ text: "hello", truncated: false });
        const [url, init] = env.fetch.mock.calls[0];
        expect(url).toBe(
            "http://127.0.0.1:12345/wave/stream-local-file?path=" + encodeURIComponent("/work/2969/fixtures.json")
        );
        expect(init.headers).toEqual({ Range: "bytes=0-100" });
        expect(init.redirect).toBe("error");
    });

    it("says when the file went on past what it shows", async () => {
        env.fetch.mockResolvedValue(answer("x".repeat(101)));
        expect(await readLocalText("/work/big.log", undefined, 100)).toEqual({
            text: "x".repeat(100),
            truncated: true,
        });
    });

    it("reads an empty file, which a range cannot be satisfied for, as an empty text", async () => {
        env.fetch.mockResolvedValue(new Response(null, { status: 416 }));
        expect(await readLocalText("/work/empty.txt")).toEqual({ text: "", truncated: false });
    });

    it("fails on any other answer, a missing file included", async () => {
        env.fetch.mockResolvedValue(new Response("nope", { status: 404 }));
        await expect(readLocalText("/work/gone.txt")).rejects.toThrow("404");
    });

    it("fails when the request itself does", async () => {
        env.fetch.mockImplementation(() => Promise.reject(new TypeError("network down")));
        await expect(readLocalText("/work/a.txt")).rejects.toThrow("network down");
    });

    it("fails when the body cannot be read to the end", async () => {
        const broken = {
            ok: true,
            status: 206,
            arrayBuffer: () => Promise.reject(new Error("connection reset")),
        };
        env.fetch.mockResolvedValue(broken);
        await expect(readLocalText("/work/a.txt")).rejects.toThrow("connection reset");
    });

    it("passes the abort signal on, so a material left behind stops reading", async () => {
        env.fetch.mockResolvedValue(answer("a"));
        const controller = new AbortController();
        await readLocalText("/work/a.txt", controller.signal);
        expect(env.fetch.mock.calls[0][1].signal).toBe(controller.signal);
    });
});
