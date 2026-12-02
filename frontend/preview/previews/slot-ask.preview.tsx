// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The question a run of the developer's own asks when every heavy-work slot is taken (#2768, FR-SHELL-161), on invented data
// (two agents hold the two slots of a computer), under the Local CI button of its card. At the top of the CI/CD panel's Actions
// section it is the cicd-live preview's ?open=1&ask=1. ?theme=light shows the light theme, ?lang=fr the French words,
// ?state=busy the question of a busy computer, ?state=one a computer with one slot, ?state=starting an answer on its way,
// ?state=failed an answer that failed.

import { I18nModel } from "../../moltenterm-shell/i18n/i18n";
import { SlotAsk } from "../../moltenterm-shell/mission/slot-ask";
import type { SlotBusy } from "../../moltenterm-shell/mission/slot-ask-model";
import "../../moltenterm-shell/molten-button.css";
import "../../moltenterm-shell/moltenterm-shell.css";
import { MoltenButton } from "../../moltenterm-shell/suite/button";
import "../../moltenterm-shell/suite/button.css";
import { PopoverSurface } from "../../moltenterm-shell/suite/popover";

const query = new URLSearchParams(globalThis.location?.search);
if (query.get("lang")) {
    I18nModel.getInstance().setLanguageSetting(query.get("lang"));
}
if (query.get("theme") === "light") {
    globalThis.document?.documentElement.classList.add("mt-light", "df-light");
}
const State = query.get("state") ?? "taken";

const Hilda = { id: "s7", agent: "Hilda", ticket: 2758, kind: "vitest" };
const Sven = { id: "s8", agent: "Sven", ticket: 2761, kind: "gotest" };

const Scenes: Record<string, SlotBusy> = {
    taken: { holders: [Hilda, Sven], inuse: 2, ceiling: 2, open: true },
    one: { holders: [Hilda], inuse: 1, ceiling: 1, open: true },
    busy: { holders: [], inuse: 0, ceiling: 2, open: false },
};

const busy = Scenes[State] ?? Scenes.taken;
const starting = State === "starting";
const error = State === "failed" ? "The local CI could not start: the project's commands changed." : undefined;

function Cell({ title, children }: { title: string; children: React.ReactNode }) {
    return (
        <section className="flex flex-col gap-2">
            <h2 className="text-11 font-semibold tracking-wider text-muted uppercase">{title}</h2>
            {children}
        </section>
    );
}

function Ask({ className }: { className?: string }) {
    return (
        <SlotAsk
            busy={busy}
            starting={starting}
            error={error}
            onAnswer={() => {}}
            onCancel={() => {}}
            className={className}
        />
    );
}

export function SlotAskPreview() {
    return (
        <div className="flex flex-col gap-6 bg-surface-0 p-6 text-primary" data-testid="slot-ask-preview">
            <Cell title="Under the Local CI button, in its card">
                <PopoverSurface portal={false} elevation="popover" className="flex w-80 flex-col gap-2 p-2 text-12">
                    <div className="rounded-4 border border-border px-2 py-1 text-secondary">develop</div>
                    <MoltenButton variant="primary" type="button">
                        Run the CI on develop
                    </MoltenButton>
                    <Ask />
                </PopoverSurface>
            </Cell>
        </div>
    );
}

export default SlotAskPreview;
