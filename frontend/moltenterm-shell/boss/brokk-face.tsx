// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// Brokk's small face beside what he says (FR-BOSS-005, FR-BOSS-007, AC18, #2149): a message of his in a conversation, a
// notification about a request of his. His still, framed as everywhere (boss-portrait.css), and over it the one clip that
// every small face shares (brokk-face-live.tsx). A part that does not load leaves the still, and the next face asks again.

import { cn } from "@/util/util";
import { type ComponentType, memo, useEffect, useState } from "react";
import { BossPortrait } from "./boss-portrait";
import "./brokk-face.css";

let LiveFace: ComponentType = null;

function useLiveFace(): ComponentType {
    const [, redraw] = useState(0);
    useEffect(() => {
        if (LiveFace != null) {
            return;
        }
        let here = true;
        import("./brokk-face-live").then(
            (m) => {
                LiveFace = m.BrokkFaceLive;
                if (here) {
                    redraw((n) => n + 1);
                }
            },
            (e) => console.log("brokk's small face: the clip did not load, his still stays", e)
        );
        return () => {
            here = false;
        };
    }, []);
    return LiveFace;
}

export const BrokkFace = memo(function BrokkFace({ className }: { className?: string }) {
    const Live = useLiveFace();
    return (
        <span className={cn("mt-brokk-small-face", className)} aria-hidden data-testid="brokk-face">
            <BossPortrait>{Live != null ? <Live /> : null}</BossPortrait>
        </span>
    );
});
