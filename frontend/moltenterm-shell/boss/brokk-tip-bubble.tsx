// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// What a tip puts in Brokk's bubble (FR-BOSS-015, #2941): the light bulb, "Did you know:" and the line with its mark drawn
// as code, a close button in the corner and, under the line, the one action, "Don't show tips again". The bubble is
// brokk-bubble.tsx's; the showing is use-brokk-tip.ts's. After the action the same bubble says where to turn the tips back
// on, with no action of its own.
//
// It is part of the avatar's up-front JavaScript: it imports nothing of the portrait.

import { Lightbulb, X } from "lucide-react";
import { useT } from "../i18n/i18n";
import { MoltenButton } from "../suite/button";
import { BrokkBubble } from "./brokk-bubble";
import "./brokk-tip-bubble.css";
import { tipWords, TipWords } from "./brokk-tip-words";
import type { BrokkTip } from "./use-brokk-tip";

type Stoppable = { stopPropagation: () => void };

// The action turns the tips off and the bubble becomes the confirmation: the click must not reach the bubble, which would
// dismiss it at once.
export function turnOffClick(turnOff: () => void) {
    return (e: Stoppable) => {
        e.stopPropagation();
        turnOff();
    };
}

export function TipContent({
    words,
    closeLabel,
    turnOffLabel,
    onClose,
    onTurnOff,
}: {
    words: TipWords;
    closeLabel: string;
    turnOffLabel: string;
    onClose: () => void;
    onTurnOff: () => void;
}) {
    return (
        <>
            <div className="mt-brokk-tip-row">
                <Lightbulb className="mt-brokk-tip-bulb" aria-hidden />
                <p className="mt-brokk-tip-text" data-testid="brokk-tip-text">
                    {words.kind === "tip" ? (
                        <>
                            <span className="mt-brokk-tip-lead">{words.lead}</span> {words.before}
                            {words.marked ? <code>{words.mark}</code> : null}
                            {words.after}
                        </>
                    ) : (
                        words.text
                    )}
                </p>
                <MoltenButton
                    type="button"
                    variant="icon"
                    size="sm"
                    className="mt-brokk-tip-close"
                    aria-label={closeLabel}
                    data-tip={closeLabel}
                    onClick={onClose}
                >
                    <X aria-hidden />
                </MoltenButton>
            </div>
            {words.kind === "tip" ? (
                <div className="mt-brokk-tip-action">
                    <MoltenButton type="button" variant="secondary" size="sm" onClick={turnOffClick(onTurnOff)}>
                        {turnOffLabel}
                    </MoltenButton>
                </div>
            ) : null}
        </>
    );
}

export function BrokkTipBubble({
    tip,
    anchor,
    name,
}: {
    tip: BrokkTip;
    anchor: React.RefObject<HTMLElement>;
    name: string;
}) {
    const t = useT();
    const shown = tip.bubble;
    const words = shown != null ? tipWords(shown, t, name) : null;
    return (
        <BrokkBubble
            open={shown != null}
            contentKey={shown == null ? "" : shown.kind === "off" ? "off" : shown.entry.id}
            anchor={anchor}
            label={t("boss.tips.label", { name })}
            onDismiss={tip.dismiss}
            testId="brokk-tip"
        >
            {words != null ? (
                <TipContent
                    words={words}
                    closeLabel={t("boss.tips.close")}
                    turnOffLabel={t("boss.tips.turnOff")}
                    onClose={tip.dismiss}
                    onTurnOff={tip.turnOff}
                />
            ) : null}
        </BrokkBubble>
    );
}
