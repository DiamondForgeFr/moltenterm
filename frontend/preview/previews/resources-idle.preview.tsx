// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The companion's Resources block when a heavy-work slot did nothing for long (#3063, FR-MC-058), on the invented data of the
// validated mockup, with no app instance. ?state=idle (the default) is Clara's browser test holding the one slot for 47 min,
// 22 of them without activity, while two runs wait: "Free the slot…" asks in the row, and freeing it gives the slot to Basile's
// tests and lists Clara's command as still running without one. ?state=elsewhere is the same slot held by an agent of another
// workspace, ?state=freed the block once it was freed, ?state=off the switch of the gear turned off. ?ask=1 starts with the
// question asked in the row, ?gear=1 opens the gear's popover, where the switch "Free an idle slot by itself" is; ?width=320 is
// a narrow block; ?lang=fr, ?theme=light.

import { useState } from "react";
import type { ResourcesView } from "../../moltenterm-shell/agent-state-model";
import { ResourcesSection } from "../../moltenterm-shell/companion/companion-resources";
import {
    freedReading,
    freeIdleOff,
    idleElsewhereReading,
    IdleElsewhereStates,
    idleReading,
    IdleStates,
} from "../../moltenterm-shell/companion/companion-resources-fixture";
import { I18nModel } from "../../moltenterm-shell/i18n/i18n";

import "../../moltenterm-shell/agent-queue/agent-queue.css";
import "../../moltenterm-shell/companion/companion-dashboard.css";
import "../../moltenterm-shell/molten-button.css";
import "../../moltenterm-shell/moltenterm-shell.css";
import "../../moltenterm-shell/suite/button.css";

const query = new URLSearchParams(globalThis.location?.search);
if (query.get("lang")) {
    I18nModel.getInstance().setLanguageSetting(query.get("lang"));
}
if (query.get("theme") === "light") {
    globalThis.document?.documentElement.classList.add("mt-light", "df-light");
}

const Now = Date.UTC(2026, 11, 22, 12);
const State = query.get("state") ?? "idle";

const Readings: Record<string, (now: number) => ResourcesView> = {
    idle: idleReading,
    elsewhere: idleElsewhereReading,
    freed: freedReading,
    off: (now) => freeIdleOff(idleReading(now)),
};

export function ResourcesIdlePreview() {
    const [view, setView] = useState(() => (Readings[State] ?? idleReading)(Now));
    const [went, setWent] = useState("");
    return (
        <div
            className="df-tile-room mx-auto flex flex-col gap-4 pt-[120px]"
            style={{ width: Number(query.get("width") ?? 520) }}
        >
            <ResourcesSection
                workspaceId="ws1"
                fixture={view}
                states={State === "elsewhere" ? IdleElsewhereStates : IdleStates}
                onFree={async () => {
                    setView(freedReading(Now));
                    return { freed: true };
                }}
                onGoTo={(target) => setWent(target.blockid)}
                onWrite={async () => {}}
                onWriteFreeIdle={async (on) => {
                    setView((cur) => ({
                        ...cur,
                        settings: { ...cur.settings, freeidle: { set: !on, value: on, auto: true } },
                    }));
                }}
                askingToFree={query.get("ask") === "1"}
                settingsOpen={query.get("gear") === "1"}
            />
            {went ? (
                <p className="text-12 text-muted" data-testid="preview-went">
                    {went}
                </p>
            ) : null}
        </div>
    );
}
