// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { CopiedFlash, CopiedFlashMs, useCopiedFlash } from "./use-copied-flash";

describe("the copied flash (#2648)", () => {
    afterEach(() => {
        vi.useRealTimers();
    });

    it("raises the flag at once and lowers it after one moment, the same for every surface", async () => {
        vi.useFakeTimers();
        const seen: boolean[] = [];
        const flash = new CopiedFlash((copied) => seen.push(copied));
        flash.flash();
        expect(seen).toEqual([true]);
        await vi.advanceTimersByTimeAsync(CopiedFlashMs - 1);
        expect(seen).toEqual([true]);
        await vi.advanceTimersByTimeAsync(1);
        expect(seen).toEqual([true, false]);
    });

    it("keeps the whole confirmation for the last of two copies", async () => {
        vi.useFakeTimers();
        const seen: boolean[] = [];
        const flash = new CopiedFlash((copied) => seen.push(copied));
        flash.flash();
        await vi.advanceTimersByTimeAsync(CopiedFlashMs - 1);
        flash.flash();
        await vi.advanceTimersByTimeAsync(CopiedFlashMs - 1);
        expect(seen[seen.length - 1]).toBe(true);
        await vi.advanceTimersByTimeAsync(1);
        expect(seen[seen.length - 1]).toBe(false);
        expect(seen.filter((copied) => !copied)).toHaveLength(1);
    });

    it("lowers nothing once disposed, so a gone component's state is never set", async () => {
        vi.useFakeTimers();
        const seen: boolean[] = [];
        const flash = new CopiedFlash((copied) => seen.push(copied));
        flash.flash();
        flash.dispose();
        await vi.advanceTimersByTimeAsync(CopiedFlashMs * 2);
        expect(seen).toEqual([true]);
        expect(flash.timer).toBeNull();
    });

    it("starts a component unconfirmed, with a function that flashes", () => {
        let flashCopied: () => void = null;
        function Probe() {
            const [copied, flash] = useCopiedFlash();
            flashCopied = flash;
            return <span>{copied ? "copied" : "idle"}</span>;
        }
        expect(renderToStaticMarkup(<Probe />)).toBe("<span>idle</span>");
        expect(typeof flashCopied).toBe("function");
    });
});
