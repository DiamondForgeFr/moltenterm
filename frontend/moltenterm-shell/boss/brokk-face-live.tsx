// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The moving part of a small face (brokk-face.tsx): a canvas over his still, in the same frame, which takes the pictures of
// the one shared clip while it is on screen. Loaded with the first small face, never with the app. The clip is his loop
// awake and quiet; it makes no gesture. Nothing plays in a window nobody sees nor under reduced motion: his still shows.

import { useEffect, useRef } from "react";
import { ClipVideo, SharedClip } from "./brokk-shared-clip";
import ListeningClip from "./portrait/brokk/listening.webm?url";
import { useMotionAllowed } from "./use-brokk-live";

function makeVideo(): ClipVideo {
    const video = document.createElement("video");
    video.muted = true;
    video.loop = true;
    video.playsInline = true;
    video.preload = "auto";
    return video;
}

const Clip = new SharedClip(ListeningClip, makeVideo);

export function BrokkFaceLive() {
    return useMotionAllowed() ? <FaceCanvas /> : null;
}

function FaceCanvas() {
    const ref = useRef<HTMLCanvasElement>(null);
    useEffect(() => {
        const canvas = ref.current;
        const ctx = canvas?.getContext("2d");
        if (ctx == null) {
            return;
        }
        const paint = (video: ClipVideo) => {
            ctx.drawImage(video as unknown as HTMLVideoElement, 0, 0, canvas.width, canvas.height);
            canvas.dataset.on = "";
        };
        const letGo = Clip.hold();
        let hide: () => void = null;
        const leave = () => {
            hide?.();
            hide = null;
        };
        const observer = new IntersectionObserver((entries) => {
            const seen = entries[entries.length - 1];
            leave();
            if (!seen.isIntersecting) {
                return;
            }
            // The size the frame zooms it to, on this screen. Given by the observer: measuring here would lay the
            // conversation out again at each message that scrolls in.
            const side = Math.max(Math.round(seen.boundingClientRect.width * (window.devicePixelRatio || 1)), 1);
            if (canvas.width !== side) {
                canvas.width = canvas.height = side;
            }
            hide = Clip.show(paint);
        });
        observer.observe(canvas);
        return () => {
            observer.disconnect();
            leave();
            letGo();
        };
    }, []);
    return <canvas ref={ref} className="mt-brokk-small-face-clip" data-testid="brokk-face-clip" />;
}
