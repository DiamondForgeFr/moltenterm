// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The guide to a machine of the project's own as a runner of its remote CI (#2982, FR-MC-051): its view type and the words
// of its commands. Kept apart from the view so the tab identity and the Jobs tab know the type without the page's code.

export const MoltentermRunnerGuideView = "molten-runnerguide";

export const RunnerGuideIcon = "server";

// The page of GitHub where a new self-hosted runner of the repository is added: its files and its registration come from
// there. "" when the repository's address is not known.
export function newRunnerPage(repoUrl: string): string {
    const base = (repoUrl ?? "").replace(/\/+$/, "");
    return base ? `${base}/settings/actions/runners/new` : "";
}

export type GuideCommands = {
    token: string[];
    machine: string[];
    service: string[];
    workflow: string[];
    pipeline: string[];
    manifest: string[];
    validate: string[];
};

// The commands the guide shows, for the repository ("<owner>/<repo>" when it is not known) and the label ("<label>" when
// the project names none yet). They stay English: a command is typed as it is. A line that starts with # is a comment, and
// the caller words it.
//
// The registration token is never on a command line: it goes from gh to the clipboard, in a terminal that is not one of
// MoltenTerm's (whose scrollback MoltenTerm and the agents can read), and config.sh asks for it, which also keeps it out of
// the shell's history. config.sh runs as the dedicated user; the service is installed from an administrator account, in a
// well of its own so that pasting one well never answers config.sh's prompt with the next line.
export function guideCommands(
    repo: string,
    label: string,
    comments: Record<"token" | "machine" | "service" | "pipeline" | "manifest", string>
): GuideCommands {
    const slug = repo || "<owner>/<repo>";
    const name = label || "<label>";
    return {
        token: [
            comments.token,
            `gh api -X POST repos/${slug}/actions/runners/registration-token --jq .token | <clipboard tool>`,
        ],
        machine: [
            comments.machine,
            `sudo -u <dedicated user> ./config.sh --url https://github.com/${slug} --labels ${name}`,
        ],
        service: [comments.service, "sudo ./svc.sh install <dedicated user>", "sudo ./svc.sh start"],
        workflow: [
            "# .github/workflows/ci.yml",
            "jobs:",
            "  backend:",
            `    runs-on: [self-hosted, ${name}]`,
            "    if: github.event_name == 'push' || github.event.pull_request.head.repo.full_name == github.repository",
        ],
        pipeline: [comments.pipeline, `"ci": { "runner": "${name}", "jobs": [ … ] }`],
        manifest: [
            comments.manifest,
            `"ci": { "resources": { "machines": [ { "label": "${name}" } ] },`,
            `        "overflow": { "to": "github", "when": "loaded" } }`,
        ],
        validate: ["molten project validate"],
    };
}
