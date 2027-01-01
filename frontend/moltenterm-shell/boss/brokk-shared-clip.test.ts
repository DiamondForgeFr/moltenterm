// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

import { describe, expect, it, vi } from "vitest";
import { ClipVideo, SharedClip } from "./brokk-shared-clip";

// A video the test drives: `picture` gives the next one, as a browser does while the video plays.
function makeFakeVideo() {
    let waiting: () => void = null;
    const video = {
        src: "",
        playing: false,
        loaded: 0,
        play: vi.fn(() => {
            video.playing = true;
            return Promise.resolve();
        }),
        pause: vi.fn(() => {
            video.playing = false;
        }),
        load: vi.fn(),
        removeAttribute: vi.fn((name: string) => {
            if (name === "src") {
                video.src = "";
            }
        }),
        requestVideoFrameCallback: vi.fn((onFrame: () => void) => {
            waiting = onFrame;
            return 1;
        }),
        cancelVideoFrameCallback: vi.fn(() => {
            waiting = null;
        }),
        picture: () => {
            const onFrame = waiting;
            waiting = null;
            onFrame?.();
        },
    };
    return video;
}

function makeClip() {
    const videos: ReturnType<typeof makeFakeVideo>[] = [];
    const clip = new SharedClip("listening.webm", () => {
        const video = makeFakeVideo();
        videos.push(video);
        return video as unknown as ClipVideo;
    });
    return { clip, videos };
}

describe("one clip for every small face of Brokk's (FR-BOSS-007, AC18, #2149)", () => {
    it("makes no video and reads no file before a face is on screen", () => {
        const { clip, videos } = makeClip();
        clip.hold();
        expect(videos).toHaveLength(0);
        clip.show(() => {});
        expect(videos).toHaveLength(1);
        expect(videos[0].src).toBe("listening.webm");
    });

    it("plays one video for a hundred faces, and draws each of its pictures in each of them", () => {
        const { clip, videos } = makeClip();
        const faces = Array.from({ length: 100 }, () => vi.fn());
        faces.forEach((paint) => {
            clip.hold();
            clip.show(paint);
        });
        expect(videos).toHaveLength(1);
        expect(videos[0].play).toHaveBeenCalledTimes(1);
        videos[0].picture();
        videos[0].picture();
        for (const paint of faces) {
            expect(paint).toHaveBeenCalledTimes(2);
            expect(paint).toHaveBeenLastCalledWith(videos[0]);
        }
    });

    it("plays only while a face is on screen, and draws in none that is not", () => {
        const { clip, videos } = makeClip();
        const [first, second] = [vi.fn(), vi.fn()];
        clip.hold();
        clip.hold();
        const hideFirst = clip.show(first);
        const hideSecond = clip.show(second);
        hideFirst();
        videos[0].picture();
        expect(first).not.toHaveBeenCalled();
        expect(second).toHaveBeenCalledTimes(1);
        expect(videos[0].playing).toBe(true);
        hideSecond();
        expect(videos[0].playing).toBe(false);
        videos[0].picture();
        expect(second).toHaveBeenCalledTimes(1);
        clip.show(first);
        expect(videos).toHaveLength(1);
        expect(videos[0].playing).toBe(true);
    });

    it("gives the file back once the last face has left the page, and reads it again for the next one", () => {
        const { clip, videos } = makeClip();
        const leaveFirst = clip.hold();
        const leaveSecond = clip.hold();
        const hide = clip.show(() => {});
        leaveFirst();
        leaveFirst();
        expect(videos[0].src).toBe("listening.webm");
        hide();
        leaveSecond();
        expect(videos[0].playing).toBe(false);
        expect(videos[0].src).toBe("");
        expect(videos[0].load).toHaveBeenCalledTimes(1);
        clip.hold();
        clip.show(() => {});
        expect(videos).toHaveLength(2);
    });

    it("leaves his still when the video refuses to play", () => {
        const { clip, videos } = makeClip();
        const paint = vi.fn();
        clip.makeVideo = () => {
            const video = makeFakeVideo();
            video.play.mockImplementation(() => Promise.reject(new Error("not allowed")));
            videos.push(video);
            return video as unknown as ClipVideo;
        };
        clip.hold();
        expect(() => clip.show(paint)).not.toThrow();
        expect(paint).not.toHaveBeenCalled();
    });
});
