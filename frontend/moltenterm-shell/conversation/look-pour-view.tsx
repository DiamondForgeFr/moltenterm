// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// What the stage holds while a change of look pours (FR-CONV-008, #3171), and only then: the canvas of the lava and the steam,
// which takes no click and is told to nobody, and the ground of the terminal.

import { getBlockComponentModel } from "@/app/store/global";
import type { TermViewModel } from "@/app/view/term/term-model";
import { useLayoutEffect, useRef } from "react";
import { type TermGround, useTerminalGround } from "../header/agent-ground";
import { LookPours, Pour } from "./look-pour";
import type { PlayingPour } from "./pour/pour-play";

export function PourCanvas({ blockId, pour }: { blockId: string; pour: Pour }) {
    const canvas = useRef<HTMLCanvasElement>(null);
    const playing = useRef<PlayingPour>(null);
    // Before the paint: no frame shows the change without the pour. Another pour, or none, cuts this one short first.
    useLayoutEffect(() => {
        const pours = LookPours.getInstance();
        playing.current = pours.effect.playPour({
            canvas: canvas.current,
            onPoured: () => pours.poured(blockId, pour.id),
            onEnd: () => pours.end(blockId, pour.id),
        });
        return () => {
            playing.current?.stop();
            playing.current = null;
        };
    }, [blockId, pour.id]);
    useLayoutEffect(() => {
        if (pour.poured) {
            playing.current?.uncover();
        }
    }, [pour.poured]);
    return <canvas ref={canvas} className="mt-pour-canvas" aria-hidden data-testid="look-pour" />;
}

// The terminal paints no ground of its own: the panel does, and it is the conversation's while both show (groundLook). This
// stands under the terminal, and is cut with it when it is the terminal that leaves.
export function PourGroundView({ ground, leaving }: { ground: TermGround; leaving: boolean }) {
    return (
        <div
            className="mt-pour-ground"
            style={ground.style}
            data-pour-leaving={leaving ? "" : undefined}
            data-mt-dark-surface={ground.dark || undefined}
            aria-hidden
        />
    );
}

function ModelGround({ model, leaving }: { model: TermViewModel; leaving: boolean }) {
    return <PourGroundView ground={useTerminalGround(model)} leaving={leaving} />;
}

export function PourGround({ blockId, leaving }: { blockId: string; leaving: boolean }) {
    const model = getBlockComponentModel(blockId)?.viewModel as TermViewModel;
    return model == null ? null : <ModelGround model={model} leaving={leaving} />;
}
