// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

import { Cloud } from "lucide-react";
import { useLocale, useT } from "../i18n/i18n";
import { Tag } from "../suite/labels";
import { Material, materialForm, materialSizeText } from "./materials-model";

// The form of a material as a tag ("Copy", "Not copied · 38 KB"): a warning tint when no copy is kept. The rows of the
// list, the viewer's bar and its side column say it the same way.
export function MaterialFormTag({ m, testId }: { m: Material; testId?: string }) {
    const t = useT();
    const locale = useLocale();
    const form = materialForm(m);
    const word = t(`library.materials.form.${form.key}`);
    const size = form.warn && m.size ? materialSizeText(m.size, locale) : "";
    return (
        <Tag
            tone={form.warn ? "warning" : "neutral"}
            icon={form.key === "linkCopy" ? Cloud : undefined}
            data-testid={testId}
        >
            {size ? `${word} · ${size}` : word}
        </Tag>
    );
}
