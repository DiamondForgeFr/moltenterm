// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The suite's switch and segmented control (#2644): the one switch track every on/off setting draws, and the one track of
// exclusive segments (a radio group, or the tabs of a panel) with the arrow keys. Plain React over controls.css, like the
// rest of the kit: no app import, no Tailwind class. Text comes from the caller.

import { useRef } from "react";
import "./controls.css";
import { joinClasses, nextToggleIndex, toggleTabStop } from "./suite";

// The switch's track and knob, nothing else: the picture of an on/off setting. A row that is itself the switch
// (role="switch" on the row's button) holds it as its last child; a switch alone is a Switch.
export function SwitchTrack({ on, className }: { on: boolean; className?: string }) {
    return <span className={joinClasses("df-switch", className)} data-on={on ? "" : undefined} aria-hidden />;
}

export type SwitchProps = Omit<React.ComponentPropsWithRef<"button">, "onChange" | "role" | "aria-checked"> & {
    on: boolean;
    onChange: (on: boolean) => void;
};

// A switch with its own button: the track, then the label as children when the caller draws one. With no children the
// button is the track alone, so it needs an aria-label.
export function Switch({ on, onChange, children, className, onClick, ...rest }: SwitchProps) {
    return (
        <button
            type="button"
            role="switch"
            aria-checked={on}
            {...rest}
            className={joinClasses("df-switch-btn", className)}
            data-bare={children == null ? "" : undefined}
            onClick={(e) => {
                onClick?.(e);
                if (!e.defaultPrevented) {
                    onChange(!on);
                }
            }}
        >
            <SwitchTrack on={on} />
            {children}
        </button>
    );
}

export type Segment<T extends string> = {
    value: T;
    label: React.ReactNode;
    title?: string;
    disabled?: boolean;
    // A small shape drawn before the label (an icon, a dot).
    mark?: React.ReactNode;
    testId?: string;
    // Further data-* attributes of the segment's button.
    data?: Record<`data-${string}`, string>;
};

export type SegmentedControlProps<T extends string> = {
    // Names the group for assistive tech.
    label: string;
    segments: Segment<T>[];
    // Nothing is filled while no segment matches (a choice not made yet).
    selected: T;
    onSelect: (value: T) => void;
    // radio: exclusive options (a radio group). tabs: the tabs of a panel (a tab list).
    variant?: "radio" | "tabs";
    // sm is the small type of a panel's header.
    size?: "md" | "sm";
    // Digits that line up, for a count of days.
    numeric?: boolean;
    // A click does not take the focus: a segment in a surface whose typing must stay where it is (a command panel's input).
    keepFocus?: boolean;
    // Icons only (#2694): a segment that has a mark loses its words, which become its accessible name and its tip; the chosen
    // one keeps its fill and its liseré. true: below the container's width (the nearest ancestor that is a container, the
    // panel, never the window: ControlsCompactBelow), "always": whatever the width. A segment with no mark keeps its words.
    compact?: boolean | "always";
    className?: string;
    "data-testid"?: string;
};

// The container width under which a compact control shows icons only (controls.css, @container). A container query cannot
// read a variable, so the number lives there; this is the one place that says it for the people who read the code.
export const ControlsCompactBelow = "48rem";

function textOf(segment: Segment<string>): string | undefined {
    return typeof segment.label === "string" ? segment.label : segment.title;
}

// The segment a key moves to, as an index into segments, from the focused one (-1 when none is): the arrows wrap, Home and
// End jump to the ends, a disabled segment is skipped. -1 when the key does not move.
export function nextSegment<T extends string>(key: string, from: number, segments: Segment<T>[]): number {
    const enabled = segments.flatMap((s, i) => (s.disabled ? [] : [i]));
    const next = nextToggleIndex(key, enabled.indexOf(from), enabled.length);
    return next < 0 ? -1 : enabled[next];
}

// Exclusive segments in one bordered track, the chosen one filled and carrying the selected liseré. One tab stop; the
// arrows move the choice and apply it, Home and End jump to the ends (WAI-ARIA radio group and tabs with automatic
// activation, like ToggleGroup). A disabled segment is skipped.
export function SegmentedControl<T extends string>({
    label,
    segments,
    selected,
    onSelect,
    variant = "radio",
    size = "md",
    numeric,
    keepFocus,
    compact,
    className,
    "data-testid": testId,
}: SegmentedControlProps<T>) {
    const groupRef = useRef<HTMLDivElement>(null);
    const tabs = variant === "tabs";
    const enabled = segments.filter((s) => !s.disabled);
    const tabStop = enabled[toggleTabStop(enabled.findIndex((s) => s.value === selected))]?.value;
    const onKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
        const buttons = Array.from(groupRef.current?.querySelectorAll<HTMLButtonElement>(".df-seg-btn") ?? []);
        const next = nextSegment(e.key, buttons.indexOf(document.activeElement as HTMLButtonElement), segments);
        if (next < 0) {
            return;
        }
        e.preventDefault();
        buttons[next]?.focus();
        onSelect(segments[next].value);
    };
    return (
        <div
            ref={groupRef}
            role={tabs ? "tablist" : "radiogroup"}
            aria-label={label}
            data-role="segmented"
            data-size={size === "sm" ? "sm" : undefined}
            data-numeric={numeric ? "" : undefined}
            data-compact={compact ? (compact === "always" ? "always" : "") : undefined}
            data-testid={testId}
            className={joinClasses("df-seg", className)}
            onKeyDown={onKeyDown}
        >
            {segments.map((segment) => {
                const chosen = segment.value === selected;
                const iconOnly = compact && segment.mark != null;
                const name = iconOnly ? textOf(segment) : undefined;
                return (
                    <button
                        key={segment.value}
                        type="button"
                        role={tabs ? "tab" : "radio"}
                        aria-checked={tabs ? undefined : chosen}
                        aria-selected={tabs ? chosen : undefined}
                        aria-label={name}
                        disabled={segment.disabled}
                        data-tip={segment.title ?? name}
                        data-testid={segment.testId}
                        data-mark={iconOnly ? "" : undefined}
                        {...segment.data}
                        tabIndex={!segment.disabled && segment.value === tabStop ? 0 : -1}
                        className="df-seg-btn"
                        onMouseDown={keepFocus ? (e) => e.preventDefault() : undefined}
                        onClick={() => onSelect(segment.value)}
                    >
                        {segment.mark}
                        {iconOnly ? <span className="df-seg-label">{segment.label}</span> : segment.label}
                    </button>
                );
            })}
        </div>
    );
}
