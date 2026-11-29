// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The suite's form fields (#2644): one text field, one text area, one native select and one search field, drawn the same
// way on every surface (df-input, df-select, df-search). Plain React over fields.css, like the rest of the kit: no app
// import, no Tailwind class. Text comes from the caller. An app's own classes (a width, a margin) go in className; they
// sit in the utilities layer and win over the kit's.

import { Search, X } from "lucide-react";
import { useRef } from "react";
import "./fields.css";
import { joinClasses, type SuiteIcon } from "./suite";

export type FieldLook = {
    // md is a 28 px row (settings, lists); lg is a form's field, 13 px text on a taller box.
    size?: "md" | "lg";
    // sunk lowers the field into a tinted surface (the sidebar's forms); a plain field is transparent.
    fill?: "sunk";
    // Paths, commands, hashes.
    mono?: boolean;
};

function lookAttrs({ size, fill, mono }: FieldLook) {
    return {
        "data-size": size === "lg" ? "lg" : undefined,
        "data-fill": fill,
        "data-mono": mono ? "" : undefined,
    };
}

export type TextFieldProps = Omit<React.ComponentPropsWithRef<"input">, "size"> & FieldLook;

export function TextField({ size, fill, mono, className, ...rest }: TextFieldProps) {
    return (
        <input
            type="text"
            {...rest}
            className={joinClasses("df-input", className)}
            {...lookAttrs({ size, fill, mono })}
        />
    );
}

export type TextAreaProps = React.ComponentPropsWithRef<"textarea"> & FieldLook;

export function TextArea({ size, fill, mono, className, ...rest }: TextAreaProps) {
    return (
        <textarea
            {...rest}
            className={joinClasses("df-input df-textarea", className)}
            {...lookAttrs({ size, fill, mono })}
        />
    );
}

export type SelectFieldProps = Omit<React.ComponentPropsWithRef<"select">, "size"> & Pick<FieldLook, "size" | "fill">;

// The native select, kept on purpose: the system draws its list, so the keyboard, the type-ahead and the touch picker
// work as the person expects. The options are the caller's <option> children.
export function SelectField({ size, fill, className, children, ...rest }: SelectFieldProps) {
    return (
        <select {...rest} className={joinClasses("df-select", className)} {...lookAttrs({ size, fill })}>
            {children}
        </select>
    );
}

export type SearchFieldProps = Omit<React.ComponentPropsWithRef<"input">, "size" | "type" | "className"> &
    Pick<FieldLook, "fill" | "mono"> & {
        // The field's frame: a width, a margin.
        className?: string;
        icon?: SuiteIcon;
        // The clear button shows while the field has text, when the caller says what clearing does.
        onClear?: () => void;
        clearLabel?: string;
    };

// A text field with a magnifier before it, and a clear button after it while it holds text. The whole frame takes the
// click and focuses the input.
export function SearchField({
    fill,
    mono,
    className,
    icon: Icon = Search,
    onClear,
    clearLabel,
    ...rest
}: SearchFieldProps) {
    const inputRef = useRef<HTMLInputElement>(null);
    const filled = typeof rest.value === "string" && rest.value !== "";
    return (
        <div
            className={joinClasses("df-search", className)}
            {...lookAttrs({ fill, mono })}
            onMouseDown={(e) => {
                if (e.target === e.currentTarget || (e.target as Element).closest("svg") != null) {
                    e.preventDefault();
                    inputRef.current?.focus();
                }
            }}
        >
            <Icon aria-hidden />
            <input
                {...rest}
                ref={(node) => {
                    inputRef.current = node;
                    if (typeof rest.ref === "function") {
                        rest.ref(node);
                    } else if (rest.ref != null) {
                        rest.ref.current = node;
                    }
                }}
                type="search"
                className="df-search-input"
            />
            {onClear && filled ? (
                <button type="button" className="df-search-clear" aria-label={clearLabel} onClick={onClear}>
                    <X aria-hidden />
                </button>
            ) : null}
        </div>
    );
}
