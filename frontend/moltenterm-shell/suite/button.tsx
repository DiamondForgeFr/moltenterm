// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// DiamondForge suite kit: the button (#2639). Plain React over button.css, with no app import and no Tailwind class, so
// the folder can move to the shared kit as is (suite-language.md, "Extraction plan"). Every look of a button of the suite
// is one of the variants below, in one of two sizes: an app never writes a button recipe of its own. The app imports
// button.css after its base styles (the colour rules of the molten variants are unlayered, see button.css).

import { forwardRef } from "react";

export type MoltenButtonVariant = "primary" | "warning" | "destructive" | "secondary" | "ghost" | "link" | "icon";
export type MoltenButtonSize = "sm" | "md";

// Primary and warning are the molten call to action and carry the wave. A destructive button keeps molten-btn's
// behaviour but is calm (no fill, no wave), and the others are calm too (FR-SHELL-116).
const VariantClass: Record<MoltenButtonVariant, string> = {
    primary: "molten-btn",
    warning: "molten-btn molten-btn-warning",
    destructive: "molten-btn molten-btn-destructive",
    secondary: "molten-btn-secondary",
    ghost: "molten-btn-ghost",
    link: "molten-btn-link",
    icon: "molten-btn-icon",
};

const SizeClass: Record<MoltenButtonSize, string> = {
    sm: "molten-btn-sm",
    md: "molten-btn-md",
};

const WaveVariants = new Set<MoltenButtonVariant>(["primary", "warning"]);

// The wave of a molten button (button.css). It sits behind the content inside the button's own stacking context, so the
// content needs no wrapper; outside a .molten-btn it is not displayed.
export function MoltenWave() {
    return <i className="molten-btn-wave" aria-hidden="true" />;
}

export type MoltenButtonProps = React.ButtonHTMLAttributes<HTMLButtonElement> & {
    // The look. A call to action that does the one thing the surface is for is primary, a risky confirmation warning,
    // the confirming button of a delete destructive; everything else is secondary, and a quiet action ghost.
    variant?: MoltenButtonVariant;
    size?: MoltenButtonSize;
    // The accent drawn as text, for a ghost or a link that leads somewhere.
    tone?: "accent";
    // The button stands for something that is on or open (a pressed toggle, an open disclosure): it keeps the look of its
    // hover. The state itself still goes to assistive technology through aria-pressed or aria-expanded.
    active?: boolean;
};

// className adds layout (a width, a margin, an alignment) and, where a surface kept its own metrics, a padding or a
// radius: the kit's sizes sit in Tailwind's components layer, so a utility wins. Never a colour or a hover.
export const MoltenButton = forwardRef<HTMLButtonElement, MoltenButtonProps>(function MoltenButton(
    { variant = "secondary", size = "md", tone, active, className, children, ...rest },
    ref
) {
    const classes = [
        VariantClass[variant],
        SizeClass[size],
        tone === "accent" ? "molten-tone-accent" : "",
        active ? "molten-btn-active" : "",
        className,
    ]
        .filter((c) => c)
        .join(" ");
    return (
        <button ref={ref} className={classes} {...rest}>
            {children}
            {WaveVariants.has(variant) ? <MoltenWave /> : null}
        </button>
    );
});
