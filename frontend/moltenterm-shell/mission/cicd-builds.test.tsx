// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The Builds and releases tab of the CI/CD panel (#2699, epic #2693), drawn from this computer's runs and the registry's rows
// with a stub of the commands: the builds with their log and what they delivered, and the tag registry with its notes and its
// pages. It keeps every function of the CD tab it replaces.

import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { BuildsEnv, BuildsEnvProvider, BuildsShown, BuildsView, BuildsViewProps } from "./cicd-builds";
import type { RunRecord } from "./mission-model";
import type { RegistryRow } from "./tag-registry";

const Min = 60_000;
const Now = new Date(2026, 11, 1, 12, 0).getTime();
const Repo = "https://github.com/acme/orbit-notes";

const env: BuildsEnv = {
    useLog: () => "▶ phase: package\nbuilding the app",
    openPath: () => {},
    openLink: () => {},
};

function build(id: string, over: Partial<RunRecord> = {}): RunRecord {
    return {
        id,
        dir: "/p",
        kind: "build",
        stepid: "gold",
        title: "Gold",
        command: "npm run gold",
        startedat: Now - 5 * Min,
        finishedat: Now - 5 * Min + 9 * Min,
        state: "success",
        phases: [],
        commit: "9f8e7d6aaaa",
        logsize: 0,
        ...over,
    };
}

function row(tag: string, over: Partial<RegistryRow> = {}): RegistryRow {
    return {
        kind: "rc",
        tag,
        version: "1.0.0",
        date: new Date(Now - 3 * 86_400_000).toISOString(),
        builds: [],
        ...over,
    };
}

function props(over: Partial<BuildsViewProps> = {}): BuildsViewProps {
    return {
        runs: [
            build("b2", { state: "running", finishedat: undefined }),
            build("b1", {
                startedat: Now - 2 * 86_400_000,
                finishedat: Now - 2 * 86_400_000 + 9 * Min,
                artifact: "/builds/orbit-1.0.0/Orbit.app",
            }),
        ],
        declared: true,
        now: Now,
        rows: [
            row("v1.0.0-12", {
                builds: ["Gold"],
                github: { draft: false, latest: true, name: "v1.0.0-12" },
                notes: "Faster exports.\n\n- CSV",
            }),
            row("v1.1.0", {
                kind: "planned",
                milestone: { title: "Milestone v1.1.0", url: `${Repo}/milestone/3`, open: 2, closed: 3 },
            }),
            row("v0.9.0", { kind: "public" }),
        ],
        repoUrl: Repo,
        githubNote: "",
        githubOk: true,
        ...over,
    };
}

function render(over: Partial<BuildsViewProps> = {}) {
    return renderToStaticMarkup(
        <BuildsEnvProvider value={env}>
            <BuildsView {...props(over)} />
        </BuildsEnvProvider>
    );
}

function tagOf(html: string, testId: string): string {
    return html.match(new RegExp(`<[^>]*data-testid="${testId}"[^>]*>`))?.[0] ?? "";
}

describe("the local builds (the CD tab's first block)", () => {
    it("lists the builds with their state, name and commit, how long they took and when", () => {
        const html = render();
        expect(html.match(/data-testid="build-history-row"/g)).toHaveLength(2);
        expect(html).toContain("Local builds");
        expect(html).toContain(">Gold<");
        expect(html).toContain("9f8e7d6");
        expect(html).toContain('aria-label="running"');
        expect(html).toContain('aria-label="passed"');
        expect(html).toContain(">9 min 00<");
    });

    it("opens what a build delivered, or shows it in its folder, only for a build that succeeded and left an artifact", () => {
        const html = render();
        expect(html.match(/data-testid="build-history-open"/g)).toHaveLength(1);
        expect(html.match(/data-testid="build-history-folder"/g)).toHaveLength(1);
        expect(tagOf(html, "build-history-open")).toContain('data-tip="/builds/orbit-1.0.0/Orbit.app"');
        expect(html).toContain("Show in folder");
        const failed = render({ runs: [build("b3", { state: "failure", artifact: "/builds/x" })] });
        expect(failed).not.toContain('data-testid="build-history-open"');
    });

    it("unfolds a build's log under its row, the last lines with the whole log and a copy a click away", () => {
        const closed = render();
        expect(closed).not.toContain('data-testid="build-history-log"');
        expect(tagOf(closed, "build-history-log-toggle")).toContain('aria-expanded="false"');
        const open = render({ unfolded: ["b2"] });
        expect(open).toContain('data-testid="build-history-log"');
        expect(open).toContain("building the app");
        expect(open).toContain("Whole log");
    });

    it("keeps the ten last builds and no other kind of run", () => {
        const many = Array.from({ length: BuildsShown + 4 }, (_, i) => build(`m${i}`));
        const html = render({ runs: [build("s1", { kind: "step", title: "Deploy" }), ...many] });
        expect(html.match(/data-testid="build-history-row"/g)).toHaveLength(BuildsShown);
        expect(html).not.toContain("Deploy");
    });

    it("says no build was declared, or none ran yet, in the kit's empty line", () => {
        expect(render({ declared: false })).toContain("No local build declared");
        expect(render({ declared: true, runs: [] })).toContain("No local build yet");
        expect(render({ declared: false, runs: [build("b1")] })).not.toContain('data-testid="build-history-row"');
    });
});

describe("the tag registry (the CD tab's second block)", () => {
    it("lists planned versions, release candidates and public releases with their kind", () => {
        const html = render();
        expect(html).toContain("Tag registry");
        expect(html.match(/data-testid="registry-row"/g)).toHaveLength(3);
        expect(html.match(/data-kind="(planned|rc|public)"/g)).toEqual([
            'data-kind="rc"',
            'data-kind="planned"',
            'data-kind="public"',
        ]);
        expect(html).toContain("release candidate");
        expect(html).toContain(">planned<");
        expect(html).toContain(">public<");
    });

    it("says what GitHub knows of a release (latest, draft) and the builds made from its commit", () => {
        const html = render();
        expect(html).toContain(">latest<");
        expect(html).toContain("Gold built");
        const draft = render({ rows: [row("v2", { github: { draft: true, latest: false, name: "v2" } })] });
        expect(draft).toContain(">draft<");
    });

    it("says a tag has no release on GitHub only when GitHub was read", () => {
        expect(render({ rows: [row("v3")], githubOk: true })).toContain("tag only");
        expect(render({ rows: [row("v3")], githubOk: false })).not.toContain("tag only");
        expect(render({ rows: [row("v4", { kind: "planned" })], githubOk: true })).not.toContain("tag only");
    });

    it("says a planned version's issues, and when it is due, in the app's time words", () => {
        const html = render();
        expect(html).toContain("3 of 5 issues closed");
        expect(html).toContain("due ");
    });

    it("shows a version's notes when asked, and the page of its release or its milestone", () => {
        const closed = render();
        expect(closed).not.toContain('data-testid="registry-notes"');
        expect(closed).toContain('data-testid="registry-notes-toggle"');
        expect(closed.match(/data-testid="registry-open"/g)).toHaveLength(3);
        expect(closed).toContain("Open the milestone");
        expect(closed).toContain("Open the release page");
        const open = render({ unfolded: ["v1.0.0-12"] });
        expect(open).toContain("Faster exports.");
        expect(open).toContain("Hide notes");
    });

    it("has no page to open for a tag when the repository is unknown, and no notes button without notes", () => {
        const html = render({ repoUrl: "", rows: [row("v5", { kind: "public" })] });
        expect(html).not.toContain('data-testid="registry-open"');
        expect(html).not.toContain('data-testid="registry-notes-toggle"');
    });

    it("says why GitHub's side is missing, and that no version is tagged yet", () => {
        const html = render({ githubNote: "gh is logged out: run gh auth login in a terminal.", rows: [] });
        expect(html).toContain('data-testid="cicd-builds-github-note"');
        expect(html).toContain("No version tagged yet.");
    });
});
