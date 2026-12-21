// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The marks that say where each job of the local CI runs, and why (#2984, FR-MC-053): a Tag per place on a run's row, the
// place and the progress beside each step, the reason under the run, and the link to the remote run under its log. The words
// are cicd-where-model.ts's; this file draws them with the suite's kit and adds no colour or frame of its own.

import { cn } from "@/util/util";
import { Cloud, ExternalLink, Laptop, Lock, RotateCcw } from "lucide-react";
import { useT } from "../i18n/i18n";
import { MoltenButton } from "../suite/button";
import { Tag } from "../suite/labels";
import type { SuiteIcon } from "../suite/suite";
import type { CicdRun, CicdStep } from "./cicd-live-client";
import { placeName, remoteRunOf, runPlaceTags, runWhyGroups } from "./cicd-where-model";
import type { PhaseWhere } from "./run-row-model";

const WhereIcons: Record<PhaseWhere["kind"], SuiteIcon> = {
    here: Laptop,
    pinned: Lock,
    back: RotateCcw,
    remote: Cloud,
};

// Beside a step's text: where the job runs, with the reason in its tip.
export function PhaseWhereTrail({ where }: { where: PhaseWhere }) {
    const Icon = WhereIcons[where.kind];
    return (
        <span
            className="inline-flex shrink-0 items-center gap-1 text-12 text-muted"
            data-tip={where.tip || undefined}
            data-testid="run-row-step-where"
            data-where={where.kind}
        >
            <Icon className="size-3 shrink-0" aria-hidden />
            {where.text}
        </span>
    );
}

// The Tags of a run: one for the place it runs, or one per place with the count of jobs when it runs in both.
export function RunPlaceTags({ run }: { run: CicdRun }) {
    return (
        <>
            {runPlaceTags(run).map((tag) => (
                <Tag key={tag.place} icon={tag.place === "local" ? Laptop : Cloud} data-testid="cicd-live-place">
                    {tag.text}
                </Tag>
            ))}
        </>
    );
}

// Under a run that handed jobs over or took them back: each reason once, with the jobs it is for. The reason is the engine's
// own sentence, the one the Jobs tab and the log say.
export function RunWhyLines({ run, className }: { run: CicdRun; className?: string }) {
    const groups = runWhyGroups(run);
    if (groups.length === 0) {
        return null;
    }
    return (
        <div className={cn("mt-2 flex flex-col gap-1", className)} data-testid="cicd-live-why">
            {groups.map((group) => {
                const Icon = WhereIcons[group.kind];
                return (
                    <p
                        key={`${group.kind}:${group.reason}`}
                        className="flex min-w-0 items-start gap-2 text-12 text-secondary"
                        data-where={group.kind}
                    >
                        <Icon className="mt-0.5 size-3.5 shrink-0 text-muted" aria-hidden />
                        <span className="min-w-0">
                            <span className="font-semibold text-primary">{group.names.join(", ")}</span>
                            {" · "}
                            {group.reason}
                        </span>
                    </p>
                );
            })}
        </div>
    );
}

// Under the log of a job that ran remote: the remote run it belongs to, which opens on its page.
export function RemoteRunLink({ step, open }: { step: CicdStep; open: (url: string) => void }) {
    const t = useT();
    const link = remoteRunOf(step);
    if (link == null) {
        return null;
    }
    return (
        <MoltenButton
            variant="link"
            type="button"
            onClick={() => open(link.url)}
            data-testid="cicd-live-remote-run"
            className="inline-flex items-center gap-1"
        >
            <ExternalLink className="size-3" aria-hidden />
            {t("mc.cicd.live.remoteRun", { run: link.runid, place: placeName(link.runner) })}
        </MoltenButton>
    );
}
