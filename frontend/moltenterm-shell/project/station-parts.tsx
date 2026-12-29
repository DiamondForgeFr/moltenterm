// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The pieces the Project overview's header band is made of, shared by its two forms: the band of a project with one next
// station (next-station-header.tsx) and the band of a project with a release line open (line-station-header.tsx,
// FR-REL-010), which holds one row for the line and one for develop.

import { fireAndForget } from "@/util/util";
import { useT, useTCount } from "../i18n/i18n";
import { openWebLink } from "../open-web-link";
import type { TagTone } from "../suite/labels";
import { WorkspaceIcon } from "../workspace-icon";
import type { WorkspaceIconSource } from "../workspace-icon-model";
import type { NextStation, StationSchedule, TickerItem } from "./next-station-model";

const LatestShown = 3;

// Only a decision asks for something: it gets the warning tone, the other states stay calm. A chip that shows the due
// date asks for attention only once the day has come or passed.
export function chipTone(station: NextStation): TagTone {
    if (station.chiptitle == null) {
        return station.state === "decision" ? "warning" : "neutral";
    }
    return station.urgent ? "warning" : "neutral";
}

export function Eyebrow({ children }: { children: React.ReactNode }) {
    return <span className="text-11 font-semibold tracking-[0.14em] text-muted uppercase">{children}</span>;
}

// The workspace's badge, as the rail shows it (FR-SHELL-031 AC8); the project's initial only when there is no
// workspace to take it from.
export function ProjectBadge({ name, source }: { name: string; source: WorkspaceIconSource }) {
    if (source.image || source.logo || source.icon) {
        return (
            <span
                className="flex h-12 w-12 shrink-0 items-center justify-center rounded-6 border border-border bg-hover text-icon-20"
                aria-hidden
            >
                <WorkspaceIcon source={source} />
            </span>
        );
    }
    return (
        <span
            className="flex h-12 w-12 shrink-0 items-center justify-center rounded-6 bg-[var(--mt-action)] text-20 leading-none font-semibold text-[var(--mt-action-fg)]"
            aria-hidden
        >
            {(name || "?").slice(0, 1).toUpperCase()}
        </span>
    );
}

// The milestone after the station's, beside the version: small and muted, so the band keeps its look. The station's
// own due date is in the chip.
export function StationScheduleText({ schedule }: { schedule: StationSchedule }) {
    return (
        <span className="flex items-baseline gap-2 text-12 text-muted" data-testid="next-station-schedule">
            {schedule.then ? (
                // A button, not a link: Wave's link colour would make the line louder than the band around it.
                <button
                    type="button"
                    onClick={() => fireAndForget(() => openWebLink(schedule.then.url))}
                    className="cursor-pointer rounded-4 text-muted hover:text-primary"
                    data-tip={schedule.then.title}
                    data-testid="next-station-then"
                >
                    {schedule.then.label}
                </button>
            ) : null}
        </span>
    );
}

function ChangeText({ item }: { item: TickerItem }) {
    return (
        <>
            {item.ticket ? <span className="mr-1.5 text-[var(--mt-accent)]">#{item.ticket}</span> : null}
            {item.text}
        </>
    );
}

// The latest changes waiting on the trunk, newest first, as a fixed list (FR-SHELL-057, DS-SHELL-099): nothing moves
// by itself; the Waiting count above says how many there are in all.
export function LatestChanges({ items, trunk, total }: { items: TickerItem[]; trunk: string; total: number }) {
    const t = useT();
    const tCount = useTCount();
    const shown = items.slice(0, LatestShown);
    // The items stop at the ticker cap; the Waiting count above holds them all.
    const more = Math.max(total ?? 0, items.length) - shown.length;
    return (
        <section
            aria-label={t("project.latest.aria", { trunk })}
            className="flex flex-col gap-1 border-t border-border bg-background/60 px-4 py-2 @min-[42rem]:px-6"
            data-testid="next-station-latest"
        >
            <Eyebrow>{t("project.latest.heading", { trunk })}</Eyebrow>
            <ul className="flex min-w-0 flex-col text-12 text-secondary">
                {shown.map((item) => (
                    <li key={item.key} className="flex h-6 min-w-0 items-center">
                        {item.url ? (
                            <a
                                href={item.url}
                                onClick={(e) => {
                                    e.preventDefault();
                                    fireAndForget(() => openWebLink(item.url));
                                }}
                                className="min-w-0 cursor-pointer truncate rounded-4 hover:text-primary"
                                data-tip={t("project.latest.openTicket", { ticket: item.ticket })}
                            >
                                <ChangeText item={item} />
                            </a>
                        ) : (
                            <span className="min-w-0 truncate" data-tip={item.text}>
                                <ChangeText item={item} />
                            </span>
                        )}
                    </li>
                ))}
            </ul>
            {more > 0 ? <span className="text-11 text-muted">{tCount("project.latest.more", more)}</span> : null}
        </section>
    );
}
