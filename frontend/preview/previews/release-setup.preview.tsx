// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The release setup's blocks (#2641) on invented data: the detect step (the app type, what the repository shows of a
// pipeline) and the choices (branches, how a release is reached, tags, notes, workflows, what follows), the real steps
// over a draft made here, on the setup panel's own ground. ?lang=fr shows French, ?theme=light the light theme, ?w= the
// panel's width in px (860 by default: two columns; 1400 gives three, 420 one).

import { useState } from "react";
import { I18nModel } from "../../moltenterm-shell/i18n/i18n";
import { ChoicesStep } from "../../moltenterm-shell/mission/release-setup";
import { DetectStep } from "../../moltenterm-shell/mission/release-setup-detect";
import type { SetupChannel, SetupDraft, SetupOptions } from "../../moltenterm-shell/mission/release-setup-model";

import "../../moltenterm-shell/molten-button.css";
import "../../moltenterm-shell/moltenterm-shell.css";
import "../../moltenterm-shell/suite/button.css";

const params = new URLSearchParams(globalThis.location?.search);
const language = params.get("lang");
if (language) {
    I18nModel.getInstance().setLanguageSetting(language);
}
if (params.get("theme") === "light") {
    globalThis.document?.documentElement.classList.add("mt-light", "df-light");
}
const width = Number(params.get("w")) || 860;

const Proposal: SetupOptions = {
    kind: "on-premise",
    channels: ["rc", "public"],
    branchmodel: "promote",
    merge: "squash",
    tagprefix: "v",
    rcformat: "numeric",
    changelogs: [],
    ciworkflows: [],
    dispatch: [],
    notes: true,
    notespath: "CHANGELOG.md",
    syncback: true,
    milestone: true,
    manual: [],
    environments: [],
    reconcile: false,
    labels: [],
} as unknown as SetupOptions;

const Draft = {
    facts: {
        ongithub: true,
        branches: { trunk: "develop", release: "main" },
        rcbranchpattern: "rc-{version}",
        changelogs: [],
        workflows: [{ file: "ci.yml", role: "ci" }],
        targets: [],
        labels: [],
    },
    defaults: Proposal,
    options: Proposal,
    merges: [
        { id: "merge", allowed: true },
        { id: "squash", allowed: true },
    ],
    rcformats: [
        { id: "numeric", allowed: true },
        { id: "rcdot", allowed: true },
    ],
    branchmodels: [
        { id: "single", allowed: true },
        { id: "promote", allowed: true },
        { id: "rcpr", allowed: true },
    ],
    deploytargets: [],
    tagworkflows: { rc: [], public: [] },
    proposal: { sources: {} },
} as unknown as SetupDraft;

export function ReleaseSetupPreview() {
    const [options, setOptions] = useState<SetupOptions>(Proposal);
    const [channel, setChannel] = useState<SetupChannel>("public");
    return (
        <div className="p-4" data-testid="release-setup-preview">
            <div
                className="@container flex flex-col gap-3 bg-(--df-page) px-8 pt-4 pb-10 text-12"
                style={{ width }}
                data-testid="release-setup-sample"
            >
                <DetectStep
                    survey={null}
                    pipelineRef=""
                    appType="desktop"
                    path="describe"
                    onType={() => {}}
                    onPath={() => {}}
                />
                <ChoicesStep
                    draft={Draft}
                    options={options}
                    onChange={setOptions}
                    channel={channel}
                    setChannel={setChannel}
                    bare
                    prefilledKeys={["merge"]}
                />
            </div>
        </div>
    );
}
