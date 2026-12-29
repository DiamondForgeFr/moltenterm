// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The Remote CI block of the Jobs tab and the guide beside it (#2982, FR-MC-051): the states of the validated mockup (online,
// busy, offline, no machine, a SaaSFoundryAI project, a label no workflow uses, a state GitHub does not give) and the rule
// that holds on all of them: no field, no Register button, no address and no token (AC-4). The pixels are proven on the
// preview server (cicd-runners); these read the markup, which is what a later change breaks first.

import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { CiRunnersState, RemoteCiBlock } from "./ci-runners-block";
import type { CiRunner, CiRunners } from "./ci-runners-model";
import { RunnerGuidePage } from "./runner-guide-view";

const Now = new Date(2026, 11, 20, 14, 30, 0).getTime();

function runner(partial: Partial<CiRunner> = {}): CiRunner {
    return {
        label: "vps-atelier",
        from: "pipeline",
        file: ".molten/project.json",
        field: "ci.runner",
        line: 7,
        state: "online",
        registered: 1,
        since: Now - 12 * 60_000,
        jobs: [
            { name: "typecheck", title: "Typecheck" },
            { name: "vitest", title: "Vitest" },
            { name: "gotest", title: "Go tests" },
        ],
        files: [{ file: ".github/workflows/ci.yml", line: 12 }],
        handed: [],
        ...partial,
    };
}

function state(
    runners: CiRunner[],
    partial: Partial<CiRunners> = {},
    extra: Partial<CiRunnersState> = {}
): CiRunnersState {
    return {
        answer: { dir: "/p", at: Now - 20_000, saasfoundry: false, problems: 0, runners, ...partial },
        error: null,
        reading: false,
        refresh: () => {},
        ...extra,
    };
}

function render(next: CiRunnersState): string {
    return renderToStaticMarkup(
        <RemoteCiBlock
            state={next}
            dir="/p"
            blockId="b"
            now={Now}
            pipelinePath="/p/.molten/project.json"
            workflows={[{ file: "ci.yml", path: "/p/.github/workflows/ci.yml" }]}
        />
    );
}

function text(markup: string): string {
    return markup
        .replace(/<[^>]+>/g, " ")
        .replace(/&#x27;/g, "'")
        .replace(/\s+/g, " ")
        .trim();
}

describe("the Remote CI block (#2982)", () => {
    it("keeps GitHub's hosted runners as a row, and shows an online machine with its label, jobs and source", () => {
        const markup = render(state([runner()]));
        const words = text(markup);
        expect(words).toContain("Remote CI");
        expect(markup).toContain('data-testid="runners-hosted"');
        expect(words).toContain("GitHub's hosted runners");
        expect(words).toContain("Jobs that name no runner of the project.");
        expect(words).toContain("vps-atelier");
        expect(words).toContain("self-hosted");
        expect(words).toMatch(/Runs Typecheck, Vitest,? and Go tests \(runs-on: vps-atelier\)/);
        expect(words).toContain(".molten/project.json › ci.runner");
        expect(words).toContain("online · idle");
        expect(markup).toContain('data-state="online"');
        expect(markup).not.toContain("runner-offline-note");
    });

    it("shows a busy machine with the job this computer handed to it, and the run's page", () => {
        const markup = render(
            state([
                runner({
                    state: "busy",
                    handed: [
                        {
                            run: "418",
                            job: "gotest",
                            title: "Go tests",
                            page: "https://github.com/acme/app/actions/runs/9171",
                        },
                    ],
                }),
            ])
        );
        expect(text(markup)).toContain("busy · Go tests");
        expect(markup).toContain('data-state="busy"');
    });

    it("shows an offline machine grey with a yellow rail, never red, and says what runs here meanwhile", () => {
        const markup = render(state([runner({ state: "offline" })]));
        const words = text(markup);
        expect(words).toMatch(/offline · first seen 12 min ago/);
        expect(words).toContain("1 offline");
        expect(words).toMatch(
            /While vps-atelier is offline, Typecheck, Vitest,? and Go tests run on this computer, and each run says why\. Nothing waits for it\./
        );
        expect(markup).toContain('data-tone="warning"');
        expect(markup).not.toContain('data-tone="danger"');
        expect(markup).not.toContain('data-state="blocked"');
    });

    it("says the state is unknown when GitHub does not list the runners, in the words the backend gave", () => {
        const markup = render(
            state([
                runner({
                    state: "unknown",
                    registered: 0,
                    reason: "GitHub does not show this repository's runners to your account (listing them needs the admin role)",
                    reasontext: { code: "mission.build.github.noAdmin" },
                }),
            ])
        );
        const words = text(markup);
        expect(words).toContain("state unknown");
        expect(words).toContain(
            "GitHub does not show this repository's runners to your account (listing them needs the admin role): its jobs run on this computer until the state can be read."
        );
        expect(words).not.toContain("1 offline");
    });

    it("tells that no workflow runs on a label, and offers the workflow to open", () => {
        const markup = render(
            state([runner({ unused: true, jobs: [], files: [], open: ".github/workflows/ci.yml" })], { problems: 1 })
        );
        const words = text(markup);
        expect(words).toContain("1 to fix");
        expect(words).toContain(
            "No workflow of the repository runs on vps-atelier: its remote jobs still run on GitHub's runners."
        );
        expect(words).toContain("Open ci.yml");
    });

    it("warns about a job that a pull request can start on the machine, and calls an if on the job a second line only", () => {
        const markup = render(
            state([runner({ exposed: [".github/workflows/ci.yml › Backend"] })], { problems: 1, visibility: "private" })
        );
        const words = text(markup);
        expect(words).toContain(
            "ci.yml › Backend can be started by a pull request, which would run its code on vps-atelier"
        );
        expect(words).toContain("An if on the job only keeps your own workflows from sending a fork there by mistake");
        expect(words).toContain("1 to fix");
        expect(markup).not.toContain("data-public");
    });

    it("warns strongly on a public repository, where a fork's pull request can drop any if of the workflow", () => {
        const markup = render(
            state([runner({ exposed: [".github/workflows/ci.yml › Backend"] })], { problems: 1, visibility: "public" })
        );
        const words = text(markup);
        expect(words).toContain("ci.yml › Backend can be started by a pull request, and this repository is public");
        expect(words).toContain("a fork's pull request runs its own copy of the workflow, so it can drop any if");
        expect(words).toContain(
            "Use no self-hosted runner on a public repository, or require approval for all outside collaborators"
        );
        expect(words).not.toContain("only keeps your own workflows");
        expect(markup).toContain('data-public="true"');
        expect(markup).toContain('data-tone="danger"');
    });

    it("keeps the softer note on a private or internal repository only", () => {
        for (const visibility of ["private", "internal"]) {
            const markup = render(
                state([runner({ exposed: [".github/workflows/ci.yml › Backend"] })], { problems: 1, visibility })
            );
            expect(text(markup), visibility).toContain("anyone who can open one here reaches the machine");
            expect(markup, visibility).not.toContain("data-public");
            expect(markup, visibility).not.toContain("data-visibility-unknown");
            expect(markup, visibility).toContain('data-tone="warning"');
        }
    });

    it("treats a visibility that could not be read as public: the strong warning, which says it could not be read", () => {
        for (const visibility of ["unknown", undefined, ""]) {
            const markup = render(
                state([runner({ exposed: [".github/workflows/ci.yml › Backend"] })], { problems: 1, visibility })
            );
            const words = text(markup);
            expect(words, String(visibility)).toContain(
                "ci.yml › Backend can be started by a pull request, and this repository's visibility could not be read, so it is treated as public"
            );
            expect(words, String(visibility)).toContain(
                "a fork's pull request runs its own copy of the workflow, so it can drop any if"
            );
            expect(words, String(visibility)).toContain(
                "Use no self-hosted runner on a public repository, or require approval for all outside collaborators"
            );
            expect(words, String(visibility)).not.toContain("only keeps your own workflows");
            expect(markup, String(visibility)).toContain('data-public="true"');
            expect(markup, String(visibility)).toContain('data-visibility-unknown="true"');
            expect(markup, String(visibility)).toContain('data-tone="danger"');
        }
    });

    it("does not say the visibility could not be read on a repository known to be public", () => {
        const markup = render(
            state([runner({ exposed: [".github/workflows/ci.yml › Backend"] })], { problems: 1, visibility: "public" })
        );
        expect(text(markup)).not.toContain("could not be read");
        expect(markup).not.toContain("data-visibility-unknown");
    });

    it("invites to add a machine when the project has none, with a way to the guide and no field", () => {
        const markup = render(state([]));
        const words = text(markup);
        expect(words).toContain("Every remote job runs there.");
        expect(words).toContain("No machine of the project's own.");
        expect(words).toContain("How to add one");
        expect(markup).toContain('data-testid="runners-add"');
    });

    it("says what a SaaSFoundryAI project does with its machines today, from MoltenTerm's side", () => {
        const markup = render(
            state([runner({ from: "manifest", file: ".saasfoundry.json", field: "ci.resources.machines[0].label" })], {
                saasfoundry: true,
            })
        );
        const words = text(markup);
        expect(words).toContain("ci.overflow goes here today.");
        expect(words).toContain("MoltenTerm sends the overflow of a SaaSFoundryAI project to GitHub's runners only");
        expect(words).toContain(".saasfoundry.json › ci.resources.machines[0].label");
    });

    it("has a Guide tool in its line and a tool to read the runners again", () => {
        const markup = render(state([runner()]));
        expect(markup).toContain('data-testid="runners-guide"');
        expect(markup).toContain('data-testid="runners-refresh"');
        expect(text(markup)).toContain("Guide");
    });

    it("says it is reading, and says it when it could not", () => {
        expect(text(render({ answer: null, error: null, reading: true, refresh: () => {} }))).toContain(
            "Reading the project's runners"
        );
        expect(text(render({ answer: null, error: "gh failed", reading: false, refresh: () => {} }))).toContain(
            "The runners could not be read: gh failed"
        );
    });

    it("holds no field and no Register button, whatever the state (AC-4)", () => {
        const states: CiRunner[][] = [
            [],
            [runner()],
            [runner({ state: "busy" })],
            [runner({ state: "offline" })],
            [
                runner({
                    state: "unknown",
                    reason: "GitHub does not show this repository's runners",
                    reasontext: { code: "mission.build.github.noAdmin" },
                }),
            ],
            [runner({ unused: true, jobs: [], files: [] })],
        ];
        for (const runners of states) {
            const markup = render(state(runners));
            expect(markup, "no input").not.toMatch(/<(input|textarea|select)\b/);
            expect(markup, "no registration").not.toMatch(/regist(er|ration)/i);
            expect(markup, "no token").not.toMatch(/token/i);
            expect(markup, "no address").not.toMatch(/\b\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3}\b/);
        }
    });
});

describe("the guide (#2982)", () => {
    const page = (repo = "", url = "") =>
        renderToStaticMarkup(<RunnerGuidePage name="atelier" repo={repo} repoUrl={url} />);

    it("puts the security notes first, and the five steps after them in order", () => {
        const markup = page();
        const words = text(markup);
        const order = [
            "A machine of your own for the remote jobs",
            "1 · Before you start",
            "2 · Register the runner, on the machine",
            "3 · Run the jobs there",
            "4 · Name it in the project",
            "5 · Check",
        ].map((heading) => words.toUpperCase().indexOf(heading.toUpperCase()));
        expect(
            order.every((index) => index >= 0),
            `all there: ${order}`
        ).toBe(true);
        expect([...order].sort((a, b) => a - b)).toEqual(order);
        expect(words).toContain("A dedicated user");
        expect(words).toContain("No self-hosted runner on a public repository");
        expect(words).toContain("no personal keys");
    });

    it("shows the project's name and its repository in the commands, else placeholders", () => {
        expect(text(page())).toContain("· atelier");
        expect(page()).toContain("repos/&lt;owner&gt;/&lt;repo&gt;/actions/runners/registration-token");
        expect(page("acme/app", "https://github.com/acme/app")).toContain(
            "repos/acme/app/actions/runners/registration-token"
        );
    });

    it("links the repository's page of new runners only when it knows the repository", () => {
        expect(page()).not.toContain('data-testid="runner-guide-page"');
        expect(page("acme/app", "https://github.com/acme/app")).toContain('data-testid="runner-guide-page"');
    });

    it("has no field and no button to register", () => {
        const markup = page("acme/app", "https://github.com/acme/app");
        expect(markup).not.toMatch(/<(input|textarea|select)\b/);
        const buttons = [...markup.matchAll(/<button\b[^>]*>.*?<\/button>/g)].map((m) => m[0]);
        expect(buttons.length).toBeGreaterThan(0);
        expect(buttons.filter((button) => /regist/i.test(button))).toEqual([]);
    });

    // The token is asked for outside MoltenTerm and kept off the screen, so it is not in a scrollback MoltenTerm or an agent
    // reads. The guide says so as it is, and does not claim more than it does.
    it("asks for the token outside MoltenTerm, to the clipboard, and lets config.sh ask for it", () => {
        const words = text(page("acme/app", "https://github.com/acme/app"));
        expect(words).toContain("in a terminal that is not one of MoltenTerm's");
        expect(words).toContain("scrollback, where MoltenTerm and the agents of your workspace can read it");
        expect(words).toContain("The token goes to the clipboard and never to the screen");
        expect(words).toContain("| &lt;clipboard tool&gt;");
        expect(words).toContain("config.sh asks for the token: paste it there");
        expect(words).not.toContain("never passes through MoltenTerm");
        expect(words).not.toMatch(/--token\b/);
    });

    it("registers the runner as the dedicated user and installs the service from the administrator account", () => {
        const markup = page("acme/app", "https://github.com/acme/app");
        const words = text(markup);
        expect(words).toContain("sudo -u &lt;dedicated user&gt; ./config.sh");
        expect(words).toContain("from an administrator account");
        expect(words).toContain("The user that svc.sh takes is read on Linux only");
        expect(markup).toContain('data-testid="runner-guide-service"');
    });

    it("gives GitHub's advice on self-hosted runners: public repositories, approval, ephemeral runners", () => {
        const words = text(page());
        expect(words).toContain("No self-hosted runner on a public repository");
        expect(words).toContain("GitHub advises against it, and it is the only complete protection");
        expect(words).toContain("If it is public all the same, require approval for all outside collaborators");
        expect(words).toContain(
            'under Actions, General, "Fork pull request workflows from outside collaborators"'.replace(/"/g, "&quot;")
        );
        expect(words).toContain("Prefer an ephemeral runner");
        expect(words).toContain("config.sh --ephemeral");
    });

    // A condition in a workflow is no protection: on a pull request GitHub runs the workflow file of the pull request's own
    // merge commit, so a fork can delete the condition or add runs-on to any workflow. The guide says so, and presents the
    // condition as a second line that only keeps the project's own workflows from sending a fork there by mistake.
    it("says that a condition in a workflow is not a security boundary, and shows it as a second line", () => {
        const words = text(page());
        expect(words).toContain(
            "it can delete any if: you wrote, or add runs-on to any workflow, and its code runs on your machine"
        );
        expect(words).toContain("A condition in a workflow is not a security boundary.");
        expect(words).toContain("add a condition as a second line");
        expect(words).toContain("it keeps your own workflows from sending a fork's run to the machine by mistake");
        expect(words).toContain("it does not stop a fork, whose pull request carries its own copy of the workflow");
        expect(words).not.toContain("keep forks out");
        expect(words).not.toContain("Keep the jobs that use the runner to pushes");
    });

    it("gives a button to copy each well of commands", () => {
        const markup = page();
        expect(markup.match(/data-testid="runner-guide-copy"/g)?.length).toBe(7);
    });
});
