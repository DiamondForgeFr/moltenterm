// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The way into the Queue view from the two blocks that already show what waits (FR-MC-055, #2986): the companion's Resources
// block and the Project view's Agents at work. It is a row of words and a link; the link opens Brokk's group on the Queue
// view, scrolled to the project's tasks when the block is a project's. It opens only by the developer's click, as all that
// opens. The Queue view itself loads with Brokk's Agents panel, so this row costs the startup nothing but this file.

import { ArrowRight } from "lucide-react";
import { AgentsViewModel } from "../boss/brokk-agents-view";
import { useLocale, useT, useTCount } from "../i18n/i18n";
import { MoltenButton } from "../suite/button";
import { ordinalForm } from "./queue-model";
import "./see-queue.css";

// "2nd, 5th and 6th": the places of this project's launches on this computer, in the language's ordinal words.
export function usePlacesText(): (places: readonly number[]) => string {
    const t = useT();
    const locale = useLocale();
    return (places) => {
        const words = places.map((n) => `${n}${t(`companion.resources.ordinal.${ordinalForm(locale, n)}`)}`);
        if (words.length < 2) {
            return words.join("");
        }
        return t("queue.entry.and", { list: words.slice(0, -1).join(", "), last: words[words.length - 1] });
    };
}

// What waits on this computer, in one sentence: "5 tasks wait for a slot, 4 for an agent's place".
export function useWaitingText(): (slots: number, agents: number) => string {
    const t = useT();
    const tc = useTCount();
    return (slots, agents) => {
        if (slots === 0 && agents === 0) {
            return t("queue.empty.title");
        }
        if (slots === 0) {
            return tc("queue.entry.agentsAlone", agents);
        }
        return agents === 0
            ? tc("queue.entry.slots", slots)
            : `${tc("queue.entry.slots", slots)}, ${tc("queue.entry.agents", agents)}`;
    };
}

export function SeeQueue({ text, dir = "", testId }: { text: string; dir?: string; testId: string }) {
    const t = useT();
    return (
        <div className="mt-q-see" data-testid={testId}>
            <span className="mt-q-see-text">{text}</span>
            <MoltenButton
                type="button"
                variant="link"
                tone="accent"
                size="sm"
                className="mt-q-see-link"
                data-testid="see-queue"
                onClick={() => AgentsViewModel.getInstance().openQueue({ dir })}
            >
                {t("queue.seeQueue")}
                <ArrowRight size={12} aria-hidden />
            </MoltenButton>
        </div>
    );
}
