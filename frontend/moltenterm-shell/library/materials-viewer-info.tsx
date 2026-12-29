// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The viewer's side column and its (i) button, as the viewer draws them until the metadata index (#3005, FR-MAT-020) has
// its own: two blocks of flat rows, "To find it again" and "Where it comes from", from what the registry already has. The
// names and the props of MaterialInfo and MaterialInfoToggle are those of #3005's material-info.tsx on purpose, so that its
// pull request only swaps what materials-viewer-seam.ts exports: the section and the viewer never change.

import { Box, Info, Search } from "lucide-react";
import { ReactNode } from "react";
import { TFunction, useLocale, useT } from "../i18n/i18n";
import { StateMark } from "../state-mark";
import { BarTool } from "../suite/bar-tool";
import { Callout } from "../suite/labels";
import { BlockRows, SectionBlock } from "../suite/suite";
import { when } from "../time-format";
import { workspaceShownName } from "../workspace-default-name";
import {
    linkHost,
    Material,
    materialAt,
    materialOriginKey,
    materialPlaceText,
    materialSizeText,
    materialVersion,
} from "./materials-model";
import { materialShownName, ticketTitleFromFolder } from "./materials-viewer-model";
import { MaterialFormTag } from "./materials-viewer-tags";

// A keyword and how many materials of the project carry it.
export type KeywordCount = { keyword: string; count: number };

// What the column asks the registry for once there is an index: the keyword edit and the text of the copy.
export type MaterialInfoCalls = {
    editKeyword: (m: Material, keyword: string, remove: boolean) => Promise<Material>;
    readText: (m: Material) => Promise<string>;
};

export type MaterialInfoProps = {
    material: Material;
    // The keywords the project's materials use: what the keyword field proposes.
    known: KeywordCount[];
    // Whether the column is unfolded: a folded column draws nothing.
    open?: boolean;
    // The workspace the library is in, and the view the material is open in now, for "Where it lives".
    currentWorkspaceId?: string;
    live?: { workspace: string; view: string };
    calls?: MaterialInfoCalls;
    className?: string;
};

function Fact({ label, children, sub, id }: { label: string; children: ReactNode; sub?: ReactNode; id?: string }) {
    return (
        <div className="mt-vw-fact" data-testid={id ? `library-viewer-fact-${id}` : undefined}>
            <span className="mt-vw-fact-label">{label}</span>
            <span className="mt-vw-fact-value">
                {children}
                {sub ? <span className="mt-vw-fact-sub">{sub}</span> : null}
            </span>
        </div>
    );
}

function originText(t: TFunction, m: Material): string {
    const key = materialOriginKey(m);
    return key ? t(`library.materials.origin.${key}`, { agent: m.agent ?? "" }) : "";
}

function FindBlock({ m }: { m: Material }) {
    const t = useT();
    const ticketTitle = m.ticket ? ticketTitleFromFolder(m.workfolder ?? "", m.ticket) : "";
    const original = m.originalname && m.originalname !== m.title ? m.originalname : "";
    const rows: ReactNode[] = [];
    if (m.ticket) {
        rows.push(
            <Fact
                key="ticket"
                id="ticket"
                label={t("library.materials.viewer.find.ticket")}
                sub={ticketTitle ? t("library.materials.viewer.find.ticketFrom") : null}
            >
                <span className="mt-vw-tk">#{m.ticket}</span>
                {ticketTitle ? ` ${ticketTitle}` : ""}
            </Fact>
        );
    }
    if (original) {
        rows.push(
            <Fact key="original" id="original" label={t("library.materials.viewer.find.original")}>
                {original}
            </Fact>
        );
    }
    if (m.subject) {
        rows.push(
            <Fact key="subject" id="subject" label={t("library.materials.viewer.find.subject")}>
                {m.subject}
            </Fact>
        );
    }
    return (
        <SectionBlock
            icon={Search}
            title={t("library.materials.viewer.find.title")}
            summary={t("library.materials.viewer.find.summary")}
            data-testid="library-viewer-find"
        >
            <BlockRows>
                {rows.length > 0 ? (
                    rows
                ) : (
                    <Callout tone="info" compact>
                        {t("library.materials.viewer.find.nothing")}
                    </Callout>
                )}
            </BlockRows>
        </SectionBlock>
    );
}

function FromBlock({
    m,
    currentWorkspaceId,
    live,
}: {
    m: Material;
    currentWorkspaceId?: string;
    live?: { workspace: string; view: string };
}) {
    const t = useT();
    const locale = useLocale();
    const at = materialAt(m);
    const origin = originText(t, m);
    const version = materialVersion(m);
    const size = materialSizeText(m.size, locale);
    const fileName = materialShownName(m);
    const place = materialPlaceText(m, live ?? null, currentWorkspaceId ?? "", (name) =>
        name ? workspaceShownName(name, t) : ""
    );
    return (
        <SectionBlock
            icon={Box}
            title={t("library.materials.viewer.from.title")}
            summary={t("library.materials.viewer.from.summary")}
            data-testid="library-viewer-from"
        >
            <BlockRows>
                {m.agent ? (
                    <Fact id="agent" label={t("library.materials.viewer.from.agent")}>
                        {m.agent}
                    </Fact>
                ) : null}
                {origin ? (
                    <Fact id="origin" label={t("library.materials.viewer.from.origin")}>
                        {origin}
                    </Fact>
                ) : null}
                {at ? (
                    <Fact id="date" label={t("library.materials.viewer.from.date")}>
                        {when(at, "moment", { locale })}
                    </Fact>
                ) : null}
                {m.link ? (
                    <Fact id="link" label={t("library.materials.viewer.from.address")} sub={linkHost(m.link) || null}>
                        {m.link}
                    </Fact>
                ) : null}
                {fileName ? (
                    <Fact
                        id="file"
                        label={t("library.materials.viewer.from.file")}
                        sub={version > 1 ? t("library.materials.version", { n: version }) : null}
                    >
                        {size ? `${fileName} · ${size}` : fileName}
                    </Fact>
                ) : null}
                <Fact id="place" label={t("library.materials.viewer.from.place")}>
                    <span
                        className="mt-vw-place"
                        data-testid="library-material-place"
                        data-place={place.key.split(".").pop()}
                    >
                        {place.live ? <StateMark kind="ready" /> : null}
                        <span className="min-w-0 truncate">{t(place.key, place.vars)}</span>
                    </span>
                </Fact>
                <Fact id="state" label={t("library.materials.viewer.from.state")}>
                    <MaterialFormTag m={m} />
                </Fact>
            </BlockRows>
        </SectionBlock>
    );
}

// The column. A material whose form says nothing more than the registry's own rows still gets both blocks.
export function MaterialInfo({ material, open = true, currentWorkspaceId, live, className }: MaterialInfoProps) {
    const t = useT();
    if (material == null || !open) {
        return null;
    }
    return (
        <aside
            className={["mt-vw-blocks df-tile-room", className].filter(Boolean).join(" ")}
            aria-label={t("library.materials.viewer.infoLabel")}
            data-testid="library-viewer-info"
        >
            <FindBlock m={material} />
            <FromBlock m={material} currentWorkspaceId={currentWorkspaceId} live={live} />
        </aside>
    );
}

// The (i) button of the viewer's bar: it folds and unfolds the column.
export function MaterialInfoToggle({ open, onToggle }: { open: boolean; onToggle: (open: boolean) => void }) {
    const t = useT();
    return (
        <BarTool
            icon={Info}
            pressed={open}
            label={t(open ? "library.materials.viewer.infoHide" : "library.materials.viewer.info")}
            testId="library-viewer-info-toggle"
            onClick={() => onToggle(!open)}
        />
    );
}
