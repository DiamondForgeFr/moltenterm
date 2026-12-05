// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

import { TransmissionPortrait } from "@diamondforge/character";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { BrokkPortrait, clipNames, declarationForPoses, RestState } from "./brokk-portrait";

// #2849: what the package mounts for a face of Brokk's, read from the real package (@diamondforge/character 0.8.0) and
// his real declaration. Brokk has 31 files (four loops, ten clips between two poses, seventeen gestures); a face mounts
// the four loops (the pose's own is loaded, the others only for their first frame: `preload="metadata"`) and the clips
// that leave the pose it shows. A gesture is mounted a round before it plays, and no clip of another pose ever is. A
// package that mounted more, or loaded more ahead, fails here.

type Mounted = { name: string; preload: string };

function mounted(state: string, declaration = BrokkPortrait): Mounted[] {
    const html = renderToStaticMarkup(
        <TransmissionPortrait {...declaration} bare alt="" state={state as any} expression={null} />
    );
    return [...html.matchAll(/<video[^>]*data-video="([^"]+)"[^>]*preload="([^"]+)"/g)].map((m) => ({
        name: m[1].split("/").pop(),
        preload: m[2],
    }));
}

const Loops = ["listening", "thinking", "speaking", RestState];
const Poses = [...Loops];
const Avatar = declarationForPoses(BrokkPortrait, ["rest", "listening", "thinking"]);

describe("the clips a face of Brokk's mounts (#2849)", () => {
    it("has the files the numbers above count", () => {
        expect(clipNames(BrokkPortrait)).toHaveLength(31);
    });

    it.each(Poses)("mounts the four loops and the clips that leave %s, and nothing else", (pose) => {
        const videos = mounted(pose);
        const clips = videos.filter((v) => v.name.includes("-to-"));
        const loops = videos.filter((v) => Loops.includes(v.name));
        expect(loops.map((v) => v.name).sort()).toEqual([...Loops].sort());
        expect(clips.length).toBeGreaterThan(0);
        for (const clip of clips) {
            expect(clip.name.startsWith(`${pose}-to-`), clip.name).toBe(true);
        }
        expect(videos.length, videos.map((v) => v.name).join(" ")).toBe(loops.length + clips.length);
        expect(videos.length).toBeLessThanOrEqual(7);
    });

    it.each(Poses)("loads the loop of %s, and only the first frame of the other three", (pose) => {
        const loops = mounted(pose).filter((v) => Loops.includes(v.name));
        expect(loops.filter((v) => v.preload === "auto").map((v) => v.name)).toEqual([pose]);
        expect(loops.filter((v) => v.preload === "metadata")).toHaveLength(3);
    });

    it("mounts no gesture before a round has lined one up", () => {
        for (const pose of Poses) {
            expect(mounted(pose).filter((v) => v.name.includes("."))).toEqual([]);
        }
    });

    it("mounts for the sidebar's avatar only the clips between the poses it takes", () => {
        for (const pose of ["rest", "listening", "thinking"]) {
            const clips = mounted(pose, Avatar).filter((v) => v.name.includes("-to-"));
            for (const clip of clips) {
                expect(clip.name.split("-to-")[1], clip.name).not.toBe("speaking");
            }
        }
    });
});
