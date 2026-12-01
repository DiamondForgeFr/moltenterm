// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The Project panel's line map (FR-MC-022) on an invented project: the trunk, the release branch, two branches of work
// and a merged one. ?resource=1 adds the pr-assets branch as the collector sent it before #2732, which drew it as work
// that never ends; the collector now leaves the branches tools keep out. ?w=N the width in px, ?theme=light, ?lang=fr.

import { useEffect, useState } from "react";
import { I18nModel } from "../../moltenterm-shell/i18n/i18n";
import { LineMap } from "../../moltenterm-shell/mission/line-map";
import { MissionSnapshot, RawCommit } from "../../moltenterm-shell/mission/mission-model";

import "../../moltenterm-shell/moltenterm-shell.css";

const Hour = 60 * 60 * 1000;
const Day = 24 * Hour;

const query = new URLSearchParams(globalThis.location?.search);
if (query.get("lang")) {
    I18nModel.getInstance().setLanguageSetting(query.get("lang"));
}
if (query.get("theme") === "light") {
    globalThis.document?.documentElement.classList.add("mt-light", "df-light");
}
const Width = Number(query.get("w")) || 900;
const WithResource = query.get("resource") === "1";

const Dir = "/projects/orbit-notes";
const Now = Date.now();

function at(daysAgo: number): string {
    return new Date(Now - daysAgo * Day).toISOString();
}

function linear(prefix: string, count: number, from: number, step: number, subject: (i: number) => string): RawCommit[] {
    return Array.from({ length: count }, (_, i) => ({
        sha: `${prefix}${i}`,
        date: at(from + i * step),
        subject: subject(i),
        parents: [`${prefix}${i + 1}`],
        authordate: at(from + i * step),
    }));
}

const trunk = linear("d", 14, 0.4, 1.9, (i) => `feat(#${120 + i}): a change of the notes app`);
const release = linear("m", 3, 4, 9, (i) => `chore(#9${i}): release`);

function work(prefix: string, count: number, from: number): RawCommit[] {
    return Array.from({ length: count }, (_, i) => ({
        sha: `${prefix}${i}`,
        date: at(from + i * 0.6),
        subject: `feat: step ${count - i}`,
    }));
}

const branches = [
    { name: "develop", sha: trunk[0].sha, date: trunk[0].date, commits: trunk, fork: null },
    { name: "main", sha: release[0].sha, date: release[0].date, commits: release, fork: null },
    {
        name: "feature/142-shared-notebooks",
        sha: "f0",
        date: at(0.5),
        commits: work("f", 5, 0.5),
        fork: { sha: trunk[4].sha, date: trunk[4].date },
    },
    {
        name: "fix/147-sync-conflict",
        sha: "x0",
        date: at(1.2),
        commits: work("x", 2, 1.2),
        fork: { sha: trunk[2].sha, date: trunk[2].date },
    },
    ...(WithResource
        ? [
              {
                  name: "pr-assets",
                  sha: "p0",
                  date: at(0.3),
                  commits: work("p", 40, 0.3),
                  fork: null,
              },
          ]
        : []),
];

const snapshot: MissionSnapshot = {
    dir: Dir,
    git: {
        trunk: "develop",
        release: "main",
        current: "develop",
        branches,
        tags: [
            { name: "v1.2.0", sha: release[1].sha, date: release[1].date, notes: "Example notes." },
        ],
        merges: [],
        ahead: trunk.slice(0, 6),
        sincepublic: trunk.slice(0, 6),
        tagprefix: "v",
        lastpublic: "v1.2.0",
        versionsdeclared: true,
    },
    github: { state: "ok", workflows: [], prs: [] },
    pipeline: { path: ".molten/project.json", present: true, valid: true, errors: [], warnings: [] },
} as unknown as MissionSnapshot;

export function LineMapPreview() {
    const [ready, setReady] = useState(false);
    useEffect(() => {
        I18nModel.getInstance()
            .whenReady()
            .then(() => setReady(true));
    }, []);
    if (!ready) {
        return null;
    }
    return (
        <div className="w-full bg-(--block-bg-color) p-3 text-foreground" style={{ maxWidth: Width }}>
            <LineMap dir={Dir} snapshot={snapshot} animation={false} projectName="orbit-notes" />
        </div>
    );
}
