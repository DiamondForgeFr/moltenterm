// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The start of the explanations written ahead (FR-REV-039, #3140), kept apart from what it starts: the window starts it
// once it is up, and the code that follows the projects and tells wavesrv loads only then, never with the startup, so the
// bundle the first paint needs does not grow (on-demand-imports.test.ts).

// How long after the window is up the code loads: after the first paint and after the usage block of Brokk's group.
export const ExplanationAheadDelayMs = 4000;

// Starts following once the window is up; returns how it stops, which also stops a start whose code had not loaded yet.
// A load that failed (a chunk that did not arrive) leaves the explanations to be written as each window opens, as before.
export function startExplanationAheadWhenUp(): () => void {
    let stopped = false;
    let stop: () => void = null;
    const timer = setTimeout(() => {
        import("./explanation-ahead")
            .then((module) => {
                if (!stopped) {
                    stop = module.startExplanationAhead();
                }
            })
            .catch((e) => console.log("[review] the explanations written ahead could not start", e));
    }, ExplanationAheadDelayMs);
    return () => {
        stopped = true;
        clearTimeout(timer);
        stop?.();
        stop = null;
    };
}
