// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The guide to a machine of the project's own as a runner of its remote CI (#2982, FR-MC-051, DS-MC-034): a page opened
// beside the CI/CD panel from the Remote CI block, security notes first, then the five steps with the commands to copy. The
// same guide is in pkg/molten/agentdocs/ci-runner.md for the agents. There is no field and no Register button: MoltenTerm
// never asks for a token, a key or an address (AC-4). The developer asks for the registration token with their own gh, in a
// terminal, and carries it to the machine by hand.

import { fireAndForget } from "@/util/util";
import { Check, CircleCheck, Copy, ExternalLink, FileText, Server, ShieldAlert, Tag as TagIcon } from "lucide-react";
import { useT } from "../i18n/i18n";
import { openWebLink } from "../open-web-link";
import { MoltenButton } from "../suite/button";
import { SectionBlock, SuiteIcon } from "../suite/suite";
import { useCopiedFlash } from "../suite/use-copied-flash";
import { pathBaseName } from "../workspace-project";
import { useMissionSnapshot } from "./mission-client";
import { useActiveProject } from "./mission-frame";
import { guideCommands, newRunnerPage } from "./runner-guide-model";
import type { RunnerGuideViewModel } from "./runner-guide-view-model";

const Room = "df-tile-room flex min-h-0 flex-1 flex-col gap-6 overflow-auto py-5";

// A comment line is the well's caption: a file's name, where a command is typed. It is not copied with the commands.
function isCaption(line: string): boolean {
    return line.trimStart().startsWith("#");
}

function CodeWell({ lines, testId }: { lines: string[]; testId?: string }) {
    const t = useT();
    const [copied, flashCopied] = useCopiedFlash();
    const copy = () =>
        fireAndForget(async () => {
            await navigator.clipboard.writeText(lines.filter((line) => !isCaption(line)).join("\n"));
            flashCopied();
        });
    return (
        <div
            className="relative max-h-72 overflow-auto rounded-4 border border-border bg-sink/30 py-2 pr-10 pl-3 font-mono text-11 leading-5 text-primary"
            data-testid={testId}
        >
            <pre className="m-0 whitespace-pre-wrap break-words">
                {lines.map((line, i) => (
                    <span key={i} className={isCaption(line) ? "block text-muted" : "block"}>
                        {line}
                    </span>
                ))}
            </pre>
            <MoltenButton
                variant="icon"
                type="button"
                onClick={copy}
                className="absolute top-1.5 right-1.5"
                aria-label={copied ? t("mc.frame.copied") : t("mc.runnerGuide.copy")}
                data-tip={copied ? t("mc.frame.copied") : t("mc.runnerGuide.copy")}
                data-testid="runner-guide-copy"
            >
                {copied ? <Check className="size-3.5" aria-hidden /> : <Copy className="size-3.5" aria-hidden />}
            </MoltenButton>
        </div>
    );
}

function Step({
    n,
    title,
    icon,
    children,
    testId,
}: {
    n: number;
    title: string;
    icon: SuiteIcon;
    children: React.ReactNode;
    testId: string;
}) {
    return (
        <SectionBlock title={`${n} · ${title}`} icon={icon} data-testid={testId}>
            <div className="flex flex-col gap-3 px-4 py-3 text-(length:--df-text-row) text-secondary">{children}</div>
        </SectionBlock>
    );
}

export function RunnerGuideView(_props: ViewComponentProps<RunnerGuideViewModel>) {
    const project = useActiveProject();
    const { snapshot } = useMissionSnapshot(project.dir);
    return (
        <RunnerGuidePage
            name={project.facts?.name || pathBaseName(project.dir ?? "")}
            repo={snapshot?.github?.repo ?? ""}
            repoUrl={snapshot?.github?.url ?? ""}
        />
    );
}

// repo: "owner/name" and repoUrl: its address on GitHub, both "" while the project's repository is not known (the commands
// then carry <owner>/<repo> to fill in, and the page of new runners is not linked).
export function RunnerGuidePage({ name, repo, repoUrl }: { name: string; repo: string; repoUrl: string }) {
    const t = useT();
    const page = newRunnerPage(repoUrl);
    const commands = guideCommands(repo, "", {
        token: t("mc.runnerGuide.register.tokenComment"),
        machine: t("mc.runnerGuide.register.machineComment"),
        service: t("mc.runnerGuide.register.serviceComment"),
        pipeline: "# .molten/project.json",
        manifest: t("mc.runnerGuide.name.orComment"),
    });
    return (
        <div className="flex min-h-0 min-w-0 flex-1 flex-col" data-testid="runner-guide">
            <div className={Room}>
                <header className="flex flex-col gap-2">
                    <h1 className="flex items-baseline gap-2 text-14 font-semibold text-primary">
                        {t("mc.runnerGuide.title")}
                        {name ? <span className="text-12 font-normal text-muted">· {name}</span> : null}
                    </h1>
                    <p
                        className="text-(length:--df-text-row) leading-5 text-secondary"
                        data-testid="runner-guide-intro"
                    >
                        {t("mc.runnerGuide.intro")}
                    </p>
                </header>
                <Step n={1} title={t("mc.runnerGuide.before.title")} icon={ShieldAlert} testId="runner-guide-before">
                    <ul className="m-0 flex list-disc flex-col gap-2 pl-5">
                        <li>
                            <strong className="font-semibold text-primary">
                                {t("mc.runnerGuide.before.userLead")}
                            </strong>
                            {t("mc.runnerGuide.before.user")}
                        </li>
                        <li>
                            <strong className="font-semibold text-primary">
                                {t("mc.runnerGuide.before.forksLead")}
                            </strong>
                            {t("mc.runnerGuide.before.forks")}
                        </li>
                        <li>
                            <strong className="font-semibold text-primary">
                                {t("mc.runnerGuide.before.approvalLead")}
                            </strong>
                            {t("mc.runnerGuide.before.approval")}
                        </li>
                        <li>
                            <strong className="font-semibold text-primary">
                                {t("mc.runnerGuide.before.ephemeralLead")}
                            </strong>
                            {t("mc.runnerGuide.before.ephemeral")}
                        </li>
                        <li>{t("mc.runnerGuide.before.keep")}</li>
                    </ul>
                </Step>
                <Step n={2} title={t("mc.runnerGuide.register.title")} icon={Server} testId="runner-guide-register">
                    <p className="m-0">
                        {t("mc.runnerGuide.register.files")}{" "}
                        {page ? (
                            <MoltenButton
                                variant="link"
                                tone="accent"
                                type="button"
                                onClick={() => fireAndForget(() => openWebLink(page))}
                                className="inline-flex items-center gap-1"
                                data-testid="runner-guide-page"
                            >
                                <ExternalLink className="size-3" aria-hidden />
                                {t("mc.runnerGuide.register.page")}
                            </MoltenButton>
                        ) : null}
                    </p>
                    <p className="m-0">{t("mc.runnerGuide.register.token")}</p>
                    <CodeWell lines={commands.token} testId="runner-guide-token" />
                    <p className="m-0">{t("mc.runnerGuide.register.machine")}</p>
                    <CodeWell lines={commands.machine} testId="runner-guide-machine" />
                    <p className="m-0">{t("mc.runnerGuide.register.service")}</p>
                    <CodeWell lines={commands.service} testId="runner-guide-service" />
                    <p className="m-0">{t("mc.runnerGuide.register.serviceUser")}</p>
                </Step>
                <Step n={3} title={t("mc.runnerGuide.run.title")} icon={FileText} testId="runner-guide-run">
                    <p className="m-0">{t("mc.runnerGuide.run.intro")}</p>
                    <CodeWell lines={commands.workflow} testId="runner-guide-workflow" />
                </Step>
                <Step n={4} title={t("mc.runnerGuide.name.title")} icon={TagIcon} testId="runner-guide-name">
                    <p className="m-0">{t("mc.runnerGuide.name.intro")}</p>
                    <CodeWell lines={commands.pipeline} testId="runner-guide-pipeline" />
                    <CodeWell lines={commands.manifest} testId="runner-guide-manifest" />
                </Step>
                <Step n={5} title={t("mc.runnerGuide.check.title")} icon={CircleCheck} testId="runner-guide-check">
                    <p className="m-0">{t("mc.runnerGuide.check.intro")}</p>
                    <CodeWell lines={commands.validate} testId="runner-guide-validate" />
                    <p className="m-0">{t("mc.runnerGuide.check.outro")}</p>
                </Step>
            </div>
        </div>
    );
}
