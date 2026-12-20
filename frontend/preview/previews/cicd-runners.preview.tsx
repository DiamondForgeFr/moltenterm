// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// A machine of the project's own as a runner of its remote CI (#2982, mockup validated 2026-12-20): the Remote CI block of the
// CI/CD panel's Jobs tab, in the states of the mockup, and the guide opened beside the panel. Invented data (the project
// atelier, the machine vps-atelier); the clock is fixed, so "first seen 12 min ago" reads the same every time.
// ?state=online|busy|offline|none|sf|unused|unknown|exposed|exposedpublic|exposedunknown picks the block's state (default
// online; exposed is a private repository, exposedpublic a public one, exposedunknown one whose visibility could not be read);
// ?state=guide draws the guide instead. ?w=N the width in px (default 760), ?theme=light, ?lang=fr.

import { useEffect, useState } from "react";
import { I18nModel } from "../../moltenterm-shell/i18n/i18n";
import { RemoteCiBlock, type CiRunnersState } from "../../moltenterm-shell/mission/ci-runners-block";
import type { CiRunner, CiRunners } from "../../moltenterm-shell/mission/ci-runners-model";
import { RunnerGuidePage } from "../../moltenterm-shell/mission/runner-guide-view";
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
const Width = query.get("w") === "fluid" ? "100%" : Number(query.get("w")) || 760;
const Dir = "/projects/atelier";
const Now = new Date(2026, 11, 20, 14, 30, 0).getTime();
const Min = 60_000;

const Jobs = [
    { name: "typecheck", title: "Typecheck" },
    { name: "vitest", title: "Vitest" },
    { name: "gotest", title: "Go tests" },
];

function machine(partial: Partial<CiRunner> = {}): CiRunner {
    return {
        label: "vps-atelier",
        from: "pipeline",
        file: ".molten/project.json",
        field: "ci.runner",
        line: 7,
        state: "online",
        registered: 1,
        since: Now - 12 * Min,
        jobs: Jobs,
        files: [{ file: ".github/workflows/ci.yml", line: 12 }],
        handed: [],
        ...partial,
    };
}

const Unknown: Partial<CiRunner> = {
    label: "spare-desk",
    from: "manifest",
    file: ".saasfoundry.json",
    field: "ci.resources.machines[1].label",
    state: "unknown",
    registered: 0,
    reason: "GitHub does not show this repository's runners to your account (listing them needs the admin role)",
    reasontext: { code: "mission.build.github.noAdmin" },
    jobs: [],
    files: [{ file: ".github/workflows/nightly.yml", line: 5 }],
};

function runnersOf(name: string): CiRunner[] {
    switch (name) {
        case "busy":
            return [
                machine({
                    state: "busy",
                    handed: [
                        {
                            run: "418",
                            job: "gotest",
                            title: "Go tests",
                            page: "https://github.com/acme/atelier/actions/runs/9171",
                        },
                    ],
                }),
            ];
        case "offline":
            return [machine({ state: "offline" })];
        case "none":
            return [];
        case "sf":
            return [machine({ from: "manifest", file: ".saasfoundry.json", field: "ci.resources.machines[0].label" })];
        case "unused":
            return [machine({ unused: true, jobs: [], files: [], open: ".github/workflows/ci.yml" }), machine(Unknown)];
        case "unknown":
            return [machine(), machine(Unknown)];
        case "exposed":
        case "exposedpublic":
        case "exposedunknown":
            return [machine({ exposed: [".github/workflows/ci.yml › Backend"] })];
        default:
            return [machine()];
    }
}

const name = query.get("state") ?? "online";
const answer: CiRunners = {
    dir: Dir,
    at: Now - 20_000,
    saasfoundry: name === "sf" || name === "unknown",
    problems: ["unused", "exposed", "exposedpublic", "exposedunknown"].includes(name) ? 1 : 0,
    visibility: { exposedpublic: "public", exposed: "private", exposedunknown: "unknown" }[name],
    runners: runnersOf(name),
};
const state: CiRunnersState = { answer, error: null, reading: false, refresh: () => {} };

function Panel() {
    return (
        <div
            className="@container flex w-full flex-col overflow-hidden tabular-nums bg-(--block-bg-color) text-foreground"
            style={{ maxWidth: Width, width: Width }}
            data-testid="cicd-runners-preview"
        >
            {name === "guide" ? (
                <div className="flex min-h-0 flex-col" data-testid="cicd-runners-guide">
                    <RunnerGuidePage name="atelier" repo="acme/atelier" repoUrl="https://github.com/acme/atelier" />
                </div>
            ) : (
                <div className="df-tile-room flex flex-col gap-6 py-5">
                    <RemoteCiBlock
                        state={state}
                        dir={Dir}
                        blockId="preview-block"
                        now={Now}
                        pipelinePath={`${Dir}/.molten/project.json`}
                        workflows={[{ file: "ci.yml", path: `${Dir}/.github/workflows/ci.yml` }]}
                    />
                </div>
            )}
        </div>
    );
}

export default function CicdRunnersPreview() {
    const [ready, setReady] = useState(false);
    useEffect(() => {
        I18nModel.getInstance()
            .whenReady()
            .then(() => setReady(true));
    }, []);
    return ready ? <Panel /> : null;
}
