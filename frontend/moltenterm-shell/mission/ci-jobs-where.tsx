// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// Where each job of the local CI runs, on the Jobs tab (#2984, FR-MC-053, AC-2): its place as a Tag, the "Where it runs" menu
// that changes it, and what the change did. The menu changes a placement only through FR-MC-050's own path (ciSetPlacement,
// which writes the pipeline file of the project and leaves the commands to be trusted again): nothing here writes a file or
// trusts a command. The words are ci-jobs-where-model.ts's.

import { fireAndForget } from "@/util/util";
import { Cloud, Laptop, Lock, SlidersHorizontal } from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import { useT } from "../i18n/i18n";
import { serverErrorText } from "../i18n/server-text";
import { MenuPopover } from "../menu/menu-popover";
import { MoltenButton } from "../suite/button";
import { Callout, Tag } from "../suite/labels";
import { OptionList, RadioDot } from "../suite/suite";
import { choiceKeyTarget, whereMenu, type JobWhere, type WhereChoice, type WhereMenuItem } from "./ci-jobs-where-model";
import type { CicdJob } from "./cicd-live-client";
import { ciPlacements, ciSetPlacement } from "./mission-client";
import type { CiPlacementResult, CiPlacements } from "./mission-model";

const PipelineFile = ".molten/project.json";

// What the last change of a job's placement did: what wavesrv wrote and where, or why it refused.
export type PlacementChange = { result?: CiPlacementResult; error?: string };

export type PlacementApi = {
    // Where each job of the local CI goes; absent while it is not read.
    placements?: CiPlacements;
    changes: Record<string, PlacementChange>;
    // The job whose placement is being written.
    busy: string;
    choose: (job: string, choice: WhereChoice) => void;
};

// The placements of the project, read when the tab opens and again when the pipeline or a run changes (stamp), and after
// each change. A read that fails keeps the last one: the tab does not depend on it.
export function useJobPlacements(dir: string, stamp: string): PlacementApi {
    const [placements, setPlacements] = useState<CiPlacements>(null);
    const [changes, setChanges] = useState<Record<string, PlacementChange>>({});
    const [busy, setBusy] = useState("");
    const [reloads, setReloads] = useState(0);
    useEffect(() => {
        if (!dir) {
            return;
        }
        let cancelled = false;
        fireAndForget(async () => {
            try {
                const next = await ciPlacements(dir);
                if (!cancelled && next?.dir === dir) {
                    setPlacements(next);
                }
            } catch {
                // The last read stays.
            }
        });
        return () => {
            cancelled = true;
        };
    }, [dir, stamp, reloads]);
    const choose = useCallback(
        (job: string, choice: WhereChoice) => {
            setBusy(job);
            fireAndForget(async () => {
                try {
                    const result = await ciSetPlacement(dir, job, choice === "default" ? undefined : choice);
                    setChanges((current) => ({ ...current, [job]: { result } }));
                } catch (e) {
                    setChanges((current) => ({ ...current, [job]: { error: serverErrorText(e) } }));
                } finally {
                    setBusy("");
                    setReloads((n) => n + 1);
                }
            });
        },
        [dir]
    );
    return { placements, changes, busy, choose };
}

const WhereIcons: Record<JobWhere["kind"], typeof Laptop> = {
    here: Laptop,
    pinned: Lock,
    remote: Cloud,
    loaded: Cloud,
};

// After the job's name: where it goes.
export function WhereTag({ where }: { where: JobWhere }) {
    return (
        <Tag icon={WhereIcons[where.kind]} data-tip={where.tip} data-testid="ci-job-where" data-where={where.kind}>
            {where.tag}
        </Tag>
    );
}

const ChoiceAttr = "data-where-choice";

// The arrows, Home and End move the focus from one choice to the next and write nothing: a choice rewrites the project's
// pipeline file, so only a click, Enter or Space on the focused choice picks it. (A native radio would pick on the arrow.)
export function moveChoiceFocus(e: React.KeyboardEvent<HTMLElement>) {
    const rows = Array.from(e.currentTarget.querySelectorAll<HTMLElement>(`[${ChoiceAttr}]`));
    const target = choiceKeyTarget(e.key, rows.indexOf(e.target as HTMLElement), rows.length);
    if (target == null) {
        return;
    }
    e.preventDefault();
    e.stopPropagation();
    rows[target].focus();
}

// The choices of a job's menu: one button each, with what it does under it.
export function WhereChoiceList({
    label,
    items,
    own,
    selectedLabel,
    onChoose,
}: {
    label: string;
    items: WhereMenuItem[];
    own: JobWhere["own"];
    selectedLabel: string;
    onChoose: (choice: WhereChoice) => void;
}) {
    return (
        <OptionList role="menu" aria-label={label} onKeyDown={moveChoiceFocus}>
            {items.map((item) => {
                const selected = own === item.choice;
                return (
                    <div key={item.choice} data-testid={`ci-job-where-${item.choice}`}>
                        <button
                            type="button"
                            role="menuitemradio"
                            aria-checked={selected}
                            className="df-option-row w-full cursor-pointer text-left outline-none focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-(--mt-focus-ring)"
                            data-selected={selected ? "" : undefined}
                            data-where-choice={item.choice}
                            onClick={() => onChoose(item.choice)}
                        >
                            <RadioDot />
                            <span className="df-option-label">{item.label}</span>
                            {selected ? <span className="df-option-selected">{selectedLabel}</span> : null}
                        </button>
                        <p className="pr-3 pl-8 text-12 text-muted">{item.note}</p>
                    </div>
                );
            })}
        </OptionList>
    );
}

// The button of a job's row and the card of its four choices. A job that needs this computer, or that no remote job runs,
// has nothing to choose: its button says why and does nothing.
export function WhereMenuButton({ job, where, api }: { job: CicdJob; where: JobWhere; api: PlacementApi }) {
    const t = useT();
    const [anchor, setAnchor] = useState<HTMLElement>(null);
    const [open, setOpen] = useState(false);
    if (where.locked === "pinned") {
        return (
            <MoltenButton
                variant="secondary"
                size="sm"
                type="button"
                disabled
                className="inline-flex items-center gap-1.5"
                data-tip={t("mc.jobs.page.where.pinnedTip")}
                data-testid="ci-job-where-pinned"
            >
                <Lock className="size-3" aria-hidden />
                {t("mc.jobs.page.where.pinnedButton")}
            </MoltenButton>
        );
    }
    const locked = where.locked === "noremote";
    const busy = api.busy === job.key;
    const items = whereMenu(job, api.placements, where.runner);
    return (
        <span ref={setAnchor} className="relative inline-flex">
            <MoltenButton
                variant="secondary"
                size="sm"
                type="button"
                disabled={locked || busy}
                aria-expanded={open}
                onClick={() => setOpen(!open)}
                className="inline-flex items-center gap-1.5"
                data-tip={locked ? t("mc.jobs.page.where.noRemoteTip") : undefined}
                data-testid="ci-job-where-button"
            >
                <SlidersHorizontal className="size-3" aria-hidden />
                {t("mc.jobs.page.where.button")}
            </MoltenButton>
            {open && anchor != null ? (
                <MenuPopover
                    anchor={anchor}
                    onClose={() => setOpen(false)}
                    className="flex w-80 flex-col gap-2"
                    ariaLabel={t("mc.jobs.page.where.menu.title", { job: job.name || job.key })}
                    focusManaged
                    placement="bottom-end"
                >
                    <p className="text-12 font-semibold text-primary">
                        {t("mc.jobs.page.where.menu.title", { job: job.name || job.key })}
                    </p>
                    <WhereChoiceList
                        label={t("mc.jobs.page.where.menu.title", { job: job.name || job.key })}
                        items={items}
                        own={where.own}
                        selectedLabel={t("mc.jobs.page.where.menu.selected")}
                        onChoose={(choice) => {
                            setOpen(false);
                            api.choose(job.key, choice);
                        }}
                    />
                    <p className="text-12 text-muted">{t("mc.jobs.page.where.menu.trust", { file: PipelineFile })}</p>
                </MenuPopover>
            ) : null}
        </span>
    );
}

// Under a job's row: what its last change did, or why the engine refused it. Nothing changes without saying so.
export function WhereChangeRow({ change, where }: { change: PlacementChange; where: JobWhere }) {
    const t = useT();
    if (change?.error) {
        return (
            <Callout tone="danger" compact data-testid="ci-job-where-error">
                {change.error}
            </Callout>
        );
    }
    const result = change?.result;
    if (result == null) {
        return where?.checkout ? (
            <Callout compact data-testid="ci-job-where-checkout">
                {where.checkout}
            </Callout>
        ) : null;
    }
    const file = result.file || PipelineFile;
    const text = !result.changed
        ? t("mc.jobs.page.where.result.same", { file })
        : result.inproject
          ? t("mc.jobs.page.where.result.written", { file })
          : t("mc.jobs.page.where.result.writtenCheckout", { file, folder: result.folder });
    const warnings = result.warnings ?? [];
    return (
        <Callout compact plain={warnings.length > 0} data-testid="ci-job-where-result">
            {text}
            {warnings.length > 0 ? (
                <>
                    <span className="mt-1 block">{t("mc.jobs.page.where.result.warnings")}</span>
                    <code
                        className="block font-mono text-11 break-words whitespace-pre-wrap text-secondary"
                        data-testid="ci-job-where-warnings"
                    >
                        {warnings.join("\n")}
                    </code>
                </>
            ) : null}
        </Callout>
    );
}
