// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The Project panel's line map (FR-MC-022) on an invented project: the trunk, the release branch, two branches of work
// and a merged one. ?resource=1 adds the pr-assets branch as the collector sent it before #2732, which drew it as work
// that never ends; the collector now leaves the branches tools keep out. ?w=N the width in px, ?theme=light, ?lang=fr.
// ?rc=open an RC is open (FR-REL-010): its lane between main and develop, its fixes with the state of their carry, its
// candidate and, with ?gold=1, the gold marker on the commit it was built from; ?rc=closed the RC was closed and rejoined develop.

import { TabRpcClient } from "@/app/store/wshrpcutil";
import { useEffect, useState } from "react";
import { I18nModel } from "../../moltenterm-shell/i18n/i18n";
import { LineMap } from "../../moltenterm-shell/mission/line-map";
import { MissionBuildsCommand } from "../../moltenterm-shell/mission/mission-client";
import { MissionSnapshot, RawCommit } from "../../moltenterm-shell/mission/mission-model";
import { installPreviewRpc } from "../mock/preview-rpc";
import { rcLineFacts, RcName, SecondFix } from "../mock/rc-line-fixture";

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
const RcDemo = query.get("rc");
const WithGold = query.get("gold") === "1";

const Dir = "/projects/orbit-notes";
const Now = Date.now();

function at(daysAgo: number): string {
    return new Date(Now - daysAgo * Day).toISOString();
}

function linear(
    prefix: string,
    count: number,
    from: number,
    step: number,
    subject: (i: number) => string
): RawCommit[] {
    return Array.from({ length: count }, (_, i) => ({
        sha: `${prefix}${i}`,
        date: at(from + i * step),
        subject: subject(i),
        parents: [`${prefix}${i + 1}`],
        authordate: at(from + i * step),
    }));
}

const trunkWork = linear("d", 14, 0.4, 1.9, (i) => `feat(#${120 + i}): a change of the notes app`);
// A closed RC came back into develop by a merge commit, which the map reads as a merged branch named for its version.
const closedMerge: RawCommit = {
    sha: "dm",
    date: at(1),
    subject: `Merge pull request #310 from acme/${RcName}`,
    parents: ["d1", "rcside"],
    authordate: at(1),
};
const trunk = RcDemo === "closed" ? [closedMerge, ...trunkWork] : trunkWork;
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

// With an RC the last public release is v1.1.0, the RC being 1.2.0.
const Public = RcDemo ? "v1.1.0" : "v1.2.0";
const tags = [
    { name: Public, sha: release[1].sha, date: release[1].date, notes: "Example notes." },
    ...(RcDemo ? [{ name: "v1.2.0-1", sha: "d1", date: at(1.5) }] : []),
];

const merges =
    RcDemo === "closed"
        ? [
              {
                  sha: closedMerge.sha,
                  date: closedMerge.date,
                  subject: closedMerge.subject,
                  fork: { sha: "d3", date: at(6.1) },
                  commits: 5,
                  firstdate: at(5.5),
              },
          ]
        : [];

const snapshot: MissionSnapshot = {
    dir: Dir,
    git: {
        trunk: "develop",
        release: "main",
        current: "develop",
        branches,
        tags,
        merges,
        ahead: trunk.slice(0, 6),
        sincepublic: trunk.slice(0, 6),
        tagprefix: "v",
        lastpublic: Public,
        versionsdeclared: true,
    },
    github: {
        state: "ok",
        workflows: [],
        prs: [],
        milestones: RcDemo
            ? [
                  {
                      number: 2,
                      title: "1.2.0",
                      open_issues: 0,
                      closed_issues: 16,
                      due_on: new Date(Now + 4 * Day).toISOString(),
                      html_url: "https://example.test/milestone/2",
                  },
              ]
            : [],
    },
    pipeline: { path: ".molten/project.json", present: true, valid: true, errors: [], warnings: [] },
    line: RcDemo === "open" ? { ...rcLineFacts(Now), cut: "d3", cutdate: at(6.1) } : null,
    // What the collector works out for the number (FR-REL-011): the RC's while one is open, else the commits' minor step.
    nextrelease:
        RcDemo === "open"
            ? {
                  public: { channel: "public", how: "line", base: "1.2.0", tag: "v1.2.0", level: "minor", reason: "" },
                  rc: { channel: "rc", how: "line", base: "1.2.0", tag: "v1.2.0-2", level: "minor", reason: "" },
              }
            : {
                  public: {
                      channel: "public",
                      how: "derived",
                      base: RcDemo ? "1.2.0" : "1.3.0",
                      tag: RcDemo ? "v1.2.0" : "v1.3.0",
                      level: "minor",
                      lastpublic: Public,
                      reason: "",
                  },
                  rc: {
                      channel: "rc",
                      how: "derived",
                      base: RcDemo ? "1.2.0" : "1.3.0",
                      tag: RcDemo ? "v1.2.0-1" : "v1.3.0-1",
                      level: "minor",
                      reason: "",
                  },
              },
} as unknown as MissionSnapshot;

// The installed gold, when asked for: built from the RC's second fix, so that the marker says how many fixes came since.
function installAnswers() {
    installPreviewRpc("preview:line-map");
    TabRpcClient.wshRpcCall = ((command: string) =>
        Promise.resolve(
            command === MissionBuildsCommand && WithGold
                ? {
                      builds: [
                          {
                              id: "gold",
                              title: "Gold",
                              kind: "gold",
                              last: { commit: SecondFix, builtAt: at(0.1), branch: RcName },
                          },
                      ],
                  }
                : null
        )) as typeof TabRpcClient.wshRpcCall;
}

export function LineMapPreview() {
    const [ready, setReady] = useState(false);
    useEffect(() => {
        installAnswers();
        I18nModel.getInstance()
            .whenReady()
            .then(() => setReady(true));
    }, []);
    if (!ready) {
        return null;
    }
    return (
        <div
            className="w-full bg-(--block-bg-color) p-3 text-foreground"
            style={{ maxWidth: Width }}
            data-testid="line-map-preview"
        >
            <LineMap dir={Dir} snapshot={snapshot} animation={false} projectName="orbit-notes" />
        </div>
    );
}
