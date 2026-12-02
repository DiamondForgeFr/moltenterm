// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The suite's meter (#2769): one thing shared out (the processor's cores, the memory), drawn as a track of parts in order
// with a ceiling marked on it and every part named in words under it. Plain React over meter.css and the --df-state-*
// slots, no app import and no Tailwind class: the folder moves as is into the shared UI kit. The numbers, the words and
// the tones are the caller's; a part is a value in the unit of the total, and the meter says no word of its own.

import type { HTMLAttributes, ReactNode } from "react";
import "./labels.css";
import "./meter.css";
import { joinClasses, type SuiteIcon } from "./suite";

// What a part is, in the heat scale's colours and the veil: running is what goes on now, running-soft the same, paler, for a
// part that is a share of it (what the agents themselves take), warning what runs outside the rules, neutral what no state
// names (the developer's own apps). free is what is left: the track itself, so only its legend key is drawn.
export const MeterTones = [
    "running",
    "running-soft",
    "warning",
    "ready",
    "blocked",
    "info",
    "neutral",
    "free",
] as const;

export type MeterTone = (typeof MeterTones)[number];

export type MeterPart = {
    id: string;
    tone: MeterTone;
    // The part's size in the unit of the meter's total.
    value: number;
    // The part named in words, with its figure: "heavy work 5.6". Under the track, one line per part, wrapped.
    legend: ReactNode;
};

export type MeterMark = {
    // Where the ceiling stands, in the unit of the total.
    at: number;
    // Its words, as a tip.
    tip?: string;
};

export type MeterProps = Omit<HTMLAttributes<HTMLDivElement>, "children"> & {
    name: ReactNode;
    icon?: SuiteIcon;
    // What the whole reads now, on the head's right: "8.3 cores of 10".
    summary?: ReactNode;
    // The whole the parts share, in the unit of their values.
    total: number;
    // In order from the track's start. A part past the total is cut: the parts never fill more than the track.
    parts: readonly MeterPart[];
    mark?: MeterMark;
    // The track's accessible name: the parts and the ceiling in one sentence, since a colour never carries a meaning alone.
    label: string;
};

// The width of each part as a share of the track, 0 to 100, in the order given. A part that would pass the total is
// scaled with the others so that together they fill the track and no more; a negative or missing value is nothing.
export function meterWidths(total: number, parts: readonly Pick<MeterPart, "value">[]): number[] {
    if (!(total > 0)) {
        return parts.map(() => 0);
    }
    const values = parts.map((p) => (p.value > 0 ? p.value : 0));
    const sum = values.reduce((a, b) => a + b, 0);
    const scale = sum > total ? total / sum : 1;
    return values.map((v) => (v * scale * 100) / total);
}

// Where a mark stands as a share of the track, 0 to 100.
export function meterMarkAt(total: number, at: number): number {
    if (!(total > 0) || !(at >= 0)) {
        return 0;
    }
    return Math.min(100, (at * 100) / total);
}

export function Meter({ name, icon: Icon, summary, total, parts, mark, label, className, ...rest }: MeterProps) {
    const widths = meterWidths(total, parts);
    return (
        <div {...rest} className={joinClasses("df-meter", className)}>
            <div className="df-meter-head">
                {Icon ? <Icon className="df-meter-icon" strokeWidth={2} aria-hidden /> : null}
                <span className="df-meter-name">{name}</span>
                {summary != null ? <span className="df-meter-sum">{summary}</span> : null}
            </div>
            <div className="df-meter-track" role="img" aria-label={label}>
                {parts.map((part, i) =>
                    part.tone === "free" ? null : (
                        <span
                            key={part.id}
                            className="df-meter-part"
                            data-part={part.tone}
                            style={{ width: `${widths[i].toFixed(2)}%` }}
                        />
                    )
                )}
                {mark != null ? (
                    <span
                        className="df-meter-mark"
                        style={{ left: `${meterMarkAt(total, mark.at).toFixed(2)}%` }}
                        data-tip={mark.tip}
                    />
                ) : null}
            </div>
            <div className="df-meter-legend">
                {parts.map((part) => (
                    <span key={part.id} className="df-meter-legend-item">
                        <span className="df-meter-swatch" data-part={part.tone} aria-hidden="true" />
                        {part.legend}
                    </span>
                ))}
            </div>
        </div>
    );
}
