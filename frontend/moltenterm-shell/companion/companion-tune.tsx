// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The Resources block's "To tune" band (#2983, FR-MC-052, DS-MC-035): what wavesrv's one tune engine proposes for this
// computer (its heavy-work budget, its system settings), as flat compact rows in the block, answered the way the CI/CD panel
// answers them (one proposal at a time, its confirmation in the row). A placement is the project's and goes through its
// commands' trust: the band says how many there are and opens the CI/CD panel on them, and applies nothing itself. Loaded
// only when the band is opened, so the block's own code stays small.

import { fireAndForget } from "@/util/util";
import { ArrowRight } from "lucide-react";
import { useMemo } from "react";
import { tCount, useT } from "../i18n/i18n";
import { ProposalRow, SettledRow, useTuneActions } from "../mission/ci-tune-block";
import { proposalsOf, settledOf } from "../mission/ci-tune-model";
import type { CiTuneState } from "../mission/ci-tune-state";
import { MoltenButton } from "../suite/button";
import { GroupHeader } from "../suite/group-header";
import { BlockRows } from "../suite/suite";

function openInCicd() {
    fireAndForget(async () => {
        const open = await import("../mission/cicd-open");
        await open.openCicdTab({ tab: "jobs", tune: true });
    });
}

export function TuneBand({ state, dir, blockId }: { state: CiTuneState; dir: string; blockId: string }) {
    const t = useT();
    const act = useTuneActions(state, dir, blockId);
    const result = state.result;
    const now = useMemo(() => Date.now(), [result]);
    if (result == null) {
        return null;
    }
    const budget = proposalsOf(result, "budget");
    const system = proposalsOf(result, "system");
    const placements = proposalsOf(result, "placement").length;
    const settled = [...settledOf(result, "budget"), ...settledOf(result, "system")];
    const count = result.proposals.length;
    if (count === 0 && settled.length === 0) {
        return null;
    }
    return (
        <>
            <GroupHeader
                form="band"
                title={t("companion.resources.tune.band")}
                count={count > 0 ? count : undefined}
                data-testid="companion-tune-band"
            />
            <BlockRows className="mt-cres-rows">
                <ul>
                    {[...budget, ...system].map((p) => (
                        <li key={p.id}>
                            <ProposalRow p={p} act={act} compact />
                        </li>
                    ))}
                    {settled.map((s) => (
                        <li key={s.id}>
                            <SettledRow s={s} now={now} act={act} compact />
                        </li>
                    ))}
                    {placements > 0 ? (
                        <li
                            className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1 px-4 py-2.5"
                            data-testid="companion-tune-placements"
                        >
                            <span className="text-(length:--df-text-row) text-secondary">
                                {tCount("companion.resources.tune.placements", placements)}
                            </span>
                            <MoltenButton
                                variant="link"
                                size="sm"
                                type="button"
                                onClick={openInCicd}
                                className="inline-flex items-center gap-1.5"
                                data-testid="companion-tune-open"
                            >
                                {t("companion.resources.tune.open")}
                                <ArrowRight className="size-3.5 shrink-0" aria-hidden />
                            </MoltenButton>
                        </li>
                    ) : null}
                </ul>
            </BlockRows>
        </>
    );
}
