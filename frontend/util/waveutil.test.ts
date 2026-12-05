// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

import { describe, expect, it, vi } from "vitest";

vi.mock("@/util/endpoints", () => ({ getWebServerEndpoint: () => "http://127.0.0.1:1234" }));

import { globalStore } from "@/app/store/jotaiStore";
import { backgroundNeedsCssTree, CssTreeLoadedAtom, cssTreeNow } from "../moltenterm-shell/lazy/css-tree-lazy";
import { computeBgStyleFromMeta, processBackgroundUrls } from "./waveutil";

describe("which backgrounds need css-tree", () => {
    it.each(["green", "burlywood", "rgba(0, 0, 0, 0.5)", "linear-gradient(135deg, purple, blue)"])(
        "%s is drawn as it is",
        (bg) => {
            expect(backgroundNeedsCssTree(bg)).toBe(false);
        }
    );

    it.each([
        "url(/home/me/pic.png)",
        "URL(/home/me/pic.png)",
        "url (/home/me/pic.png)",
        "linear-gradient(red, blue), url('a.png')",
        "image-set(url(a.png) 1x)",
        "u\\72l(a.png)",
    ])("%s goes through the check", (bg) => {
        expect(backgroundNeedsCssTree(bg)).toBe(true);
    });
});

// css-tree is 0.3 MB: a background checks its URLs through it, and it loads with the first background that names one
// (#2846). The tests run in this order: the first ones before anything has loaded it.
describe("a background without a URL", () => {
    it("is drawn as it is, without css-tree", () => {
        expect(processBackgroundUrls("green")).toBe("green");
        expect(processBackgroundUrls("background: linear-gradient(135deg, purple, blue);")).toBe(
            "linear-gradient(135deg, purple, blue)"
        );
        expect(processBackgroundUrls("background-image: radial-gradient(circle, red, blue)")).toBe(
            "radial-gradient(circle, red, blue)"
        );
        expect(processBackgroundUrls("")).toBeNull();
        expect(processBackgroundUrls("burlywood")).toBe("burlywood");
        expect(cssTreeNow()).toBeNull();
    });

    it("gives its style with the opacity and the blend mode of its meta", () => {
        const style = computeBgStyleFromMeta({ bg: "green", "bg:opacity": 0.3, "bg:blendmode": "overlay" });
        expect(style).toEqual({ background: "green", opacity: 0.3, backgroundBlendMode: "overlay" });
        expect(computeBgStyleFromMeta({}, 0.5)).toBeNull();
        expect(cssTreeNow()).toBeNull();
    });
});

describe("a background that names a URL", () => {
    it("waits for css-tree: it draws nothing yet, and the page draws again once it has loaded", async () => {
        expect(globalStore.get(CssTreeLoadedAtom)).toBe(false);
        expect(processBackgroundUrls("url(/home/me/pic.png) center")).toBeNull();
        expect(computeBgStyleFromMeta({ bg: "url(/home/me/pic.png)" }, 0.5)).toEqual({
            background: null,
            opacity: 0.5,
        });
        await vi.waitFor(() => expect(globalStore.get(CssTreeLoadedAtom)).toBe(true), { timeout: 30000 });
        expect(cssTreeNow()).not.toBeNull();
    });

    it("sends a local path through the app's file stream once css-tree has loaded", () => {
        const style = processBackgroundUrls("url(/home/me/pic.png) center / cover");
        expect(style).toContain("http://127.0.0.1:1234/wave/stream-file?path=");
        expect(style).toContain(encodeURIComponent("wsh://local//home/me/pic.png"));
        expect(style).toContain("center");
        expect(processBackgroundUrls("url(file:///home/me/pic.png)")).toContain(
            encodeURIComponent("wsh://local//home/me/pic.png")
        );
    });

    it("keeps an address on the web and an inline image as they are", () => {
        expect(processBackgroundUrls("url(https://example.com/a.png)")).toContain("https://example.com/a.png");
        expect(processBackgroundUrls("url(data:image/png;base64,AAAA)")).toContain("data:image/png;base64,AAAA");
    });

    it("refuses a relative path and any other scheme", () => {
        expect(processBackgroundUrls("url(pic.png)")).toBeNull();
        expect(processBackgroundUrls('url("javascript:alert(1)")')).toBeNull();
        expect(processBackgroundUrls("url(file://relative/pic.png)")).toBeNull();
        expect(processBackgroundUrls("linear-gradient(red, blue), url(ftp://host/pic.png)")).toBeNull();
    });

    it("gives its style once loaded, and no background for a refused one", () => {
        const style = computeBgStyleFromMeta({ bg: "url(/home/me/pic.png)", "bg:opacity": 0.4 });
        expect(style.background).toContain("/wave/stream-file?path=");
        expect(style.opacity).toBe(0.4);
        expect(computeBgStyleFromMeta({ bg: 'url("javascript:alert(1)")' }, 0.5).background).toBeNull();
    });
});
