// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// One clip for every small face of Brokk's (FR-BOSS-007, AC18, #2149). A conversation may hold a hundred of his messages:
// a video in each would decode the same pictures a hundred times, so one video plays, on no page, and each of its
// pictures is drawn into the faces on screen. It plays only while at least one is, and gives its file back when the last
// face is gone. Pure but for the video it is given, so the rules are tested without a browser.

export type ClipVideo = Pick<
    HTMLVideoElement,
    "play" | "pause" | "load" | "removeAttribute" | "requestVideoFrameCallback" | "cancelVideoFrameCallback"
> & { src: string };

// Draws the video's current picture in one face.
export type PaintFace = (video: ClipVideo) => void;

export class SharedClip {
    makeVideo: () => ClipVideo;
    url: string;
    video: ClipVideo = null;
    // The faces of the page, and those of them on screen.
    held = 0;
    onScreen = new Set<PaintFace>();
    frame: number = null;

    constructor(url: string, makeVideo: () => ClipVideo) {
        this.url = url;
        this.makeVideo = makeVideo;
    }

    // A face is on the page. Returns what the face calls when it leaves it.
    hold(): () => void {
        this.held++;
        let gone = false;
        return () => {
            if (gone) {
                return;
            }
            gone = true;
            this.held--;
            if (this.held === 0) {
                this.release();
            }
        };
    }

    // A face is on screen. Returns what the face calls when it no longer is.
    show(paint: PaintFace): () => void {
        this.onScreen.add(paint);
        this.start();
        return () => {
            this.onScreen.delete(paint);
            if (this.onScreen.size === 0) {
                this.stop();
            }
        };
    }

    start(): void {
        if (this.frame != null) {
            return;
        }
        if (this.video == null) {
            this.video = this.makeVideo();
            this.video.src = this.url;
        }
        this.awaitFrame();
        // Refused (a window that went behind meanwhile) or not playable: the faces keep his still.
        this.video.play()?.catch(() => {});
    }

    awaitFrame(): void {
        this.frame = this.video.requestVideoFrameCallback(() => {
            this.onScreen.forEach((paint) => paint(this.video));
            this.awaitFrame();
        });
    }

    stop(): void {
        if (this.frame == null) {
            return;
        }
        this.video.cancelVideoFrameCallback(this.frame);
        this.frame = null;
        this.video.pause();
    }

    release(): void {
        this.stop();
        if (this.video == null) {
            return;
        }
        // A video with no source and loaded again lets go of its decoder at once, without waiting for the collector.
        this.video.removeAttribute("src");
        this.video.load();
        this.video = null;
    }
}
