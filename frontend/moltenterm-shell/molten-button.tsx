// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// Molten call-to-action buttons (FR-SHELL-014). The look is the suite kit's (suite/button.css), drawn by MoltenButton
// (suite/button.tsx) on every surface of the app; this module only maps the classes of Wave's own Button onto it.

import { MoltenWave } from "./suite/button";

export { MoltenWave };

const CategoryTokens = new Set(["solid", "outlined", "outline", "ghost"]);
const ColourTokens = new Set(["green", "grey", "red", "yellow"]);

export type WaveButtonVariant = "primary" | "destructive" | "warning" | "secondary" | "outline" | "ghost";

export type WaveButtonStyle = {
    variant: WaveButtonVariant;
    // The classes to render, after the caller's own: Wave's colour token is replaced where Moltenterm restyles it.
    className: string;
    // Molten variants carry the wave layer.
    wave: boolean;
};

// A destructive button is calm (FR-SHELL-116, decision 9): it keeps molten-btn's behaviour but carries no wave.
const SolidColours: Record<string, { variant: WaveButtonVariant; classes: string[]; keep: boolean; wave: boolean }> =
    {
        green: { variant: "primary", classes: ["molten-btn"], keep: false, wave: true },
        red: { variant: "destructive", classes: ["molten-btn", "molten-btn-destructive"], keep: false, wave: false },
        yellow: { variant: "warning", classes: ["molten-btn", "molten-btn-warning"], keep: false, wave: true },
        grey: { variant: "secondary", classes: ["molten-btn-secondary"], keep: true, wave: false },
    };

// Wave's Button picks a category (solid, outlined, ghost) and a colour (green, grey, red, yellow) from its class
// names, solid and green by default. Whole tokens are matched: Wave sniffed substrings, so "fa-solid" on an icon
// button read as a category.
export function moltenButtonClasses(className: string): WaveButtonStyle {
    const tokens = (className ?? "").split(/\s+/).filter((t) => t !== "");
    const category = tokens.find((t) => CategoryTokens.has(t)) ?? "solid";
    const colour = tokens.find((t) => ColourTokens.has(t)) ?? "green";
    const rest = tokens.filter((t) => !ColourTokens.has(t));
    const withCategory = tokens.some((t) => CategoryTokens.has(t)) ? rest : ["solid", ...rest];

    if (category === "solid") {
        const solid = SolidColours[colour];
        const kept = solid.keep ? [colour] : [];
        return {
            variant: solid.variant,
            className: [...solid.classes, ...kept, ...withCategory].join(" "),
            wave: solid.wave,
        };
    }
    // A green outline or ghost takes the workspace accent; the others keep Wave's grey, red and yellow tokens.
    const variant: WaveButtonVariant = category === "ghost" ? "ghost" : "outline";
    const tone = colour === "green" ? ["molten-tone-accent"] : [colour];
    return {
        variant,
        className: [`molten-btn-${variant}`, ...tone, ...withCategory].join(" "),
        wave: false,
    };
}
