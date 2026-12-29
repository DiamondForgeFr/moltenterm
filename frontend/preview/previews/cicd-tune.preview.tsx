// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The tune of the heavy-work budget and of the placements (#2983, FR-MC-052, mockup validated 2026-12-20) on invented data (the
// project atelier, the machine vps-atelier), with no app instance: the Tune block of the CI/CD panel's Jobs tab, the nudge above
// the panel, and the Resources block of the companion with its "To tune" band. The clock is fixed, so "applied 2 min ago" reads
// the same every time.
// ?view=block (default) | nudge | companion. For the block, ?state=proposals (default) | confirm (the placement's confirmation
// open) | confirmbudget | failed (a refused placement) | opened (a system pane opened) | settled (an applied and a dismissed
// proposal) | undofailed (the same, with the applied one's Undo refused) | nothing | toofew | reading | unreadable | error. For the nudge, ?state=public (default) | waits | both | none.
// For the companion, ?state=open (default, the band open) | closed | nothing | settled. ?w=N the width in px (default
// 1060 for the block, 560 for the companion), ?theme=light, ?lang=fr.

import { useEffect, useState } from "react";
import "../../moltenterm-shell/agent-queue/agent-queue.css";
import "../../moltenterm-shell/companion/companion-dashboard.css";
import { ResourcesSection } from "../../moltenterm-shell/companion/companion-resources";
import { busyReading, ResourcesStates } from "../../moltenterm-shell/companion/companion-resources-fixture";
import { I18nModel, t } from "../../moltenterm-shell/i18n/i18n";
import { TuneBlock, type TuneStart } from "../../moltenterm-shell/mission/ci-tune-block";
import {
    AppliedCores,
    DevTools,
    DismissedIndexing,
    NudgePublic,
    NudgeWaits,
    PlaceGoTests,
    SecondPlace,
    SlotsLower,
    TuneDir,
    TuneNow,
    tuneReading,
} from "../../moltenterm-shell/mission/ci-tune-fixture";
import type { TuneChange, TuneResult } from "../../moltenterm-shell/mission/ci-tune-model";
import { TuneNudgeLine } from "../../moltenterm-shell/mission/ci-tune-nudge";
import type { CiTuneState } from "../../moltenterm-shell/mission/ci-tune-state";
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
const View = query.get("view") ?? "block";
const State = query.get("state") ?? (View === "companion" ? "open" : View === "nudge" ? "public" : "proposals");
const Width = query.get("w") === "fluid" ? "100%" : Number(query.get("w")) || (View === "companion" ? 560 : 1060);

const Read = tuneReading().read;

function resultOf(state: string): TuneResult {
    switch (state) {
        case "nothing":
            return tuneReading({ proposals: [], nothing: true });
        case "toofew":
            return tuneReading({ proposals: [], nothing: true, read: { ...Read, runs: 3, days: 1 } });
        case "unreadable":
            return tuneReading({ proposals: [], unreadable: true });
        case "settled":
        case "undofailed":
            return tuneReading({
                proposals: [PlaceGoTests, DevTools],
                settled: [AppliedCores, DismissedIndexing],
            });
        case "confirmbudget":
        case "failed":
            return tuneReading({ proposals: [PlaceGoTests, SecondPlace, SlotsLower, DevTools] });
        default:
            return tuneReading();
    }
}

function startOf(state: string): TuneStart {
    switch (state) {
        case "confirm":
            return { confirming: PlaceGoTests.id };
        case "confirmbudget":
            return { confirming: SlotsLower.id };
        case "failed":
            return {
                failure: {
                    id: PlaceGoTests.id,
                    error: "The pipeline file changed since it was read: read the tune again.",
                    place: true,
                },
            };
        case "undofailed":
            return { failure: { id: AppliedCores.id, error: t("server.resources.tune.undoMoved"), place: false } };
        case "opened":
            return { opened: [DevTools.id] };
        default:
            return {};
    }
}

function stateOf(state: string): CiTuneState {
    const result = state === "reading" || state === "error" ? null : resultOf(state);
    return {
        result,
        error: state === "error" ? "the backend is not there" : null,
        reading: state === "reading",
        read: () => {},
        set: () => {},
    };
}

function Block() {
    return (
        <div
            className="@container flex w-full flex-col overflow-hidden tabular-nums bg-(--block-bg-color) text-foreground"
            style={{ maxWidth: Width, width: Width }}
            data-testid="cicd-tune-preview"
        >
            <div className="df-tile-room flex flex-col gap-6 py-5">
                <TuneBlock
                    state={stateOf(State)}
                    dir={TuneDir}
                    blockId="preview-block"
                    now={TuneNow}
                    onClose={() => {}}
                    start={startOf(State)}
                />
            </div>
        </div>
    );
}

function nudgeChanges(state: string): TuneChange[] {
    switch (state) {
        case "waits":
            return [NudgeWaits];
        case "both":
            return [NudgePublic, NudgeWaits];
        case "none":
            return [];
        default:
            return [NudgePublic];
    }
}

function Nudge() {
    return (
        <div
            className="@container flex w-full flex-col overflow-hidden bg-(--block-bg-color) text-foreground"
            style={{ maxWidth: Width, width: Width }}
            data-testid="cicd-tune-preview"
        >
            <div className="df-tile-room pt-3 pb-5" data-testid="tune-nudge-room">
                <TuneNudgeLine changes={nudgeChanges(State)} onTune={() => {}} onNotNow={() => {}} />
            </div>
        </div>
    );
}

function companionTune(state: string): TuneResult {
    if (state === "nothing") {
        return tuneReading({ proposals: [], nothing: true });
    }
    if (state === "settled") {
        return tuneReading({ proposals: [DevTools], settled: [AppliedCores] });
    }
    return tuneReading({ proposals: [SlotsLower, DevTools, PlaceGoTests, SecondPlace] });
}

function Companion() {
    return (
        <div
            className="df-tile-room mx-auto flex flex-col gap-4 pt-[40px]"
            style={{ width: Width }}
            data-testid="cicd-tune-preview"
        >
            <ResourcesSection
                workspaceId="ws1"
                fixture={busyReading(TuneNow)}
                states={ResourcesStates}
                dir={TuneDir}
                tune={companionTune(State)}
                tuneOpen={State !== "closed"}
            />
        </div>
    );
}

function Scene() {
    if (View === "nudge") {
        return <Nudge />;
    }
    return View === "companion" ? <Companion /> : <Block />;
}

export default function CicdTunePreview() {
    const [ready, setReady] = useState(false);
    useEffect(() => {
        I18nModel.getInstance()
            .whenReady()
            .then(() => setReady(true));
    }, []);
    return ready ? <Scene /> : null;
}
