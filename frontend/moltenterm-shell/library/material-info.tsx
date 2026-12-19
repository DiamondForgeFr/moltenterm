// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The viewer's information column (FR-MAT-020 AC1): two blocks of flat rows. "To find it again" holds what the search reads
// besides the title (the ticket and its title, the about line an agent gave, the keywords the developer edits, the text
// read out of the copy), "Where it comes from" what the registry already knew (agent, origin, date, file, where it lives,
// state, linked files). A material whose file was refused for a possible secret has no index: its viewer has no first
// block (AC8). The viewer mounts MaterialInfo beside the material and MaterialInfoToggle in its bar; what these draw and
// call is on this computer only.

import { Box, Info, Lock, Search } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { type TFunction, useLocale, useT, useTCount } from "../i18n/i18n";
import { formatNumber } from "../i18n/i18n-core";
import { MoltenButton } from "../suite/button";
import { Callout, Tag } from "../suite/labels";
import { BlockRows, DominoLoader, SectionBlock } from "../suite/suite";
import { when } from "../time-format";
import { showToast } from "../toast-store";
import { workspaceShownName } from "../workspace-default-name";
import "./material-info.css";
import { MaterialKeywords } from "./material-keywords";
import {
    answerOf,
    type KeywordCount,
    makeLatestCall,
    materialAbout,
    materialFileName,
    materialIndexed,
    materialKeywords,
    materialTextRow,
    materialTicketRow,
    type TextRow,
} from "./materials-metadata";
import { editMaterialKeyword, readMaterialText } from "./materials-metadata-calls";
import {
    type Material,
    materialAt,
    materialForm,
    materialLinkedFiles,
    materialOriginKey,
    materialPlaceText,
    materialSizeText,
    MaterialSourcePublished,
} from "./materials-model";

// What the column asks the registry for: the keyword edit and the text. The viewer leaves it out; a test or a preview gives
// its own.
export type MaterialInfoCalls = {
    editKeyword: (m: Material, keyword: string, remove: boolean) => Promise<Material>;
    readText: (m: Material) => Promise<string>;
};

export const MaterialInfoRegistry: MaterialInfoCalls = { editKeyword: editMaterialKeyword, readText: readMaterialText };

export type MaterialInfoProps = {
    material: Material;
    // The keywords the project's materials use (projectKeywords): what the field proposes.
    known: KeywordCount[];
    // Whether the column is unfolded: the viewer's (i) button folds it, and a folded column draws nothing.
    open?: boolean;
    // The workspace the library is in, and the view the material is open in now, for "Where it lives".
    currentWorkspaceId?: string;
    live?: { workspace: string; view: string };
    calls?: MaterialInfoCalls;
    className?: string;
};

export function MaterialInfo({
    material,
    known,
    open = true,
    currentWorkspaceId,
    live,
    calls = MaterialInfoRegistry,
    className,
}: MaterialInfoProps) {
    if (material == null || !open) {
        return null;
    }
    return (
        <aside
            className={["mt-mat-info df-tile-room", className].filter(Boolean).join(" ")}
            data-testid="material-info"
        >
            {materialIndexed(material) ? <MaterialFindBlock material={material} known={known} calls={calls} /> : null}
            <MaterialOriginBlock material={material} currentWorkspaceId={currentWorkspaceId} live={live} />
        </aside>
    );
}

// The (i) button of the viewer's bar: it folds and unfolds the column.
export function MaterialInfoToggle({ open, onToggle }: { open: boolean; onToggle: (open: boolean) => void }) {
    const t = useT();
    return (
        <MoltenButton
            variant="icon"
            size="sm"
            active={open}
            aria-pressed={open}
            aria-label={t("library.materials.info.toggle")}
            data-tip={t(open ? "library.materials.info.hide" : "library.materials.info.show")}
            data-testid="material-info-toggle"
            onClick={() => onToggle(!open)}
        >
            <Info aria-hidden />
        </MoltenButton>
    );
}

function Row({ label, children, testId }: { label: string; children: React.ReactNode; testId?: string }) {
    return (
        <div className="mt-mat-info-row" data-testid={testId}>
            <span className="mt-mat-info-label">{label}</span>
            <span className="mt-mat-info-value">{children}</span>
        </div>
    );
}

function Sub({ children }: { children: React.ReactNode }) {
    return <span className="mt-mat-info-sub">{children}</span>;
}

// ---------- To find it again ----------

export function MaterialFindBlock({
    material,
    known,
    calls = MaterialInfoRegistry,
}: {
    material: Material;
    known: KeywordCount[];
    calls?: MaterialInfoCalls;
}) {
    const t = useT();
    if (!materialIndexed(material)) {
        return null;
    }
    const ticket = materialTicketRow(material);
    const about = materialAbout(material);
    const text = materialTextRow(material);
    return (
        <SectionBlock
            icon={Search}
            title={t("library.materials.info.find.title")}
            summary={t("library.materials.info.find.summary")}
            data-testid="material-info-find"
        >
            <BlockRows>
                {ticket ? (
                    <Row label={t("library.materials.info.row.ticket")} testId="material-info-ticket">
                        <span className="mt-mat-info-tk">#{ticket.ticket}</span>
                        {ticket.title ? ` ${ticket.title}` : null}
                        {ticket.title ? <Sub>{t("library.materials.info.ticketSub")}</Sub> : null}
                    </Row>
                ) : null}
                <Row label={t("library.materials.info.row.about")} testId="material-info-about">
                    {about ? (
                        <>
                            {about}
                            {material.agent ? (
                                <Sub>{t("library.materials.info.aboutBy", { agent: material.agent })}</Sub>
                            ) : null}
                        </>
                    ) : (
                        <span className="mt-mat-info-muted">{t("library.materials.info.aboutNone")}</span>
                    )}
                </Row>
                <Row label={t("library.materials.info.row.keywords")} testId="material-info-keywords">
                    <KeywordsEditor material={material} known={known} calls={calls} />
                </Row>
                {text ? <TextRowView material={material} text={text} calls={calls} /> : null}
                <Callout tone="info" compact icon={Lock} data-testid="material-info-private">
                    {t("library.materials.info.private")}
                </Callout>
            </BlockRows>
        </SectionBlock>
    );
}

function KeywordsEditor({
    material,
    known,
    calls,
}: {
    material: Material;
    known: KeywordCount[];
    calls: MaterialInfoCalls;
}) {
    const t = useT();
    const keywords = materialKeywords(material);
    const signature = keywords.join("\n");
    // What the registry answered to an edit, shown until the list brings the same material again.
    const [answered, setAnswered] = useState<string[]>(null);
    useEffect(() => setAnswered(null), [material.id, signature]);
    // The answer is for the material that asked it, and for the latest edit: one that ends after another material is shown,
    // or after a later edit began, is not shown.
    const latest = useMemo(() => makeLatestCall(), []);
    useEffect(() => latest.cancel(), [material.id, latest]);

    async function edit(keyword: string, remove: boolean): Promise<boolean> {
        const answer = await answerOf(latest, () => calls.editKeyword(material, keyword, remove));
        if (!answer.ok) {
            const e = answer.error as Error;
            showToast({
                kind: "error",
                title: t(
                    remove
                        ? "library.materials.info.keywords.removeFailed"
                        : "library.materials.info.keywords.addFailed"
                ),
                message: String(e?.message ?? e),
            });
            return false;
        }
        if (!answer.late) {
            setAnswered(answer.value?.tags ?? []);
        }
        return true;
    }

    return (
        <MaterialKeywords
            keywords={answered ?? keywords}
            known={known}
            onAdd={async (keyword) => {
                if (!(await edit(keyword, false))) {
                    throw new Error("keyword not added");
                }
            }}
            onRemove={(keyword) => void edit(keyword, true)}
        />
    );
}

function textRowValue(t: TFunction, tc: ReturnType<typeof useTCount>, row: TextRow): string {
    if (!row.lead) {
        return "";
    }
    if (row.pages > 0) {
        return tc("library.materials.info.text.withPages", row.pages, { lead: row.lead });
    }
    if (row.headings > 1) {
        return tc("library.materials.info.text.withHeadings", row.headings, { lead: row.lead });
    }
    return t("library.materials.info.text.leadOnly", { lead: row.lead });
}

function TextRowView({ material, text, calls }: { material: Material; text: TextRow; calls: MaterialInfoCalls }) {
    const t = useT();
    const tc = useTCount();
    const locale = useLocale();
    const [shown, setShown] = useState<string>(null);
    const [state, setState] = useState<"idle" | "loading" | "failed">("idle");
    // The text that comes is the one of the material that asked for it: another material shown meanwhile drops it.
    const latest = useMemo(() => makeLatestCall(), []);
    useEffect(() => {
        latest.cancel();
        setShown(null);
        setState("idle");
    }, [material.id, text.words, latest]);

    async function toggle() {
        if (shown != null) {
            setShown(null);
            return;
        }
        setState("loading");
        const answer = await answerOf(latest, () => calls.readText(material));
        if (answer.late) {
            return;
        }
        if (answer.ok) {
            setShown(answer.value);
            setState("idle");
        } else {
            setState("failed");
        }
    }

    const words = tc("library.materials.info.text.words", text.words, { words: formatNumber(locale, text.words) });
    return (
        <Row label={t("library.materials.info.row.text")} testId="material-info-text">
            {textRowValue(t, tc, text)}
            <Sub>
                {t("library.materials.info.text.andAction", { words })}{" "}
                <MoltenButton
                    variant="link"
                    size="sm"
                    className="mt-mat-info-see"
                    disabled={state === "loading"}
                    data-testid="material-info-see-text"
                    onClick={() => void toggle()}
                >
                    {state === "loading" ? <DominoLoader className="mr-1" /> : null}
                    {t(
                        state === "loading"
                            ? "library.materials.info.text.loading"
                            : shown != null
                              ? "library.materials.info.text.hide"
                              : "library.materials.info.text.see"
                    )}
                </MoltenButton>
            </Sub>
            {state === "failed" ? <Sub>{t("library.materials.info.text.failed")}</Sub> : null}
            {shown != null ? (
                <pre className="mt-mat-info-well" data-testid="material-info-text-well" tabIndex={0}>
                    {shown}
                </pre>
            ) : null}
        </Row>
    );
}

// ---------- Where it comes from ----------

export function MaterialOriginBlock({
    material,
    currentWorkspaceId,
    live,
}: {
    material: Material;
    currentWorkspaceId?: string;
    live?: { workspace: string; view: string };
}) {
    const t = useT();
    const tc = useTCount();
    const locale = useLocale();
    const originKey = materialOriginKey(material);
    const origin = originKey
        ? t(`library.materials.origin.${originKey}`, { agent: material.agent ?? "" })
        : material.source === MaterialSourcePublished
          ? t(material.agent ? "library.materials.info.publishedBy" : "library.materials.info.published", {
                agent: material.agent ?? "",
            })
          : "";
    const at = materialAt(material);
    const file = materialFileName(material);
    const place = materialPlaceText(material, live ?? null, currentWorkspaceId ?? "", (name) =>
        name ? workspaceShownName(name, t) : ""
    );
    const form = materialForm(material);
    const formWord = t(`library.materials.form.${form.key}`);
    const size = form.warn && material.size ? materialSizeText(material.size, locale) : "";
    const linked = materialLinkedFiles(material);
    return (
        <SectionBlock
            icon={Box}
            title={t("library.materials.info.from.title")}
            summary={t("library.materials.info.from.summary")}
            data-testid="material-info-from"
        >
            <BlockRows>
                {material.agent ? <Row label={t("library.materials.info.row.agent")}>{material.agent}</Row> : null}
                {origin ? <Row label={t("library.materials.info.row.origin")}>{origin}</Row> : null}
                {at ? <Row label={t("library.materials.info.row.date")}>{when(at, "moment", { locale })}</Row> : null}
                {file ? <Row label={t("library.materials.info.row.file")}>{file}</Row> : null}
                <Row label={t("library.materials.info.row.place")} testId="material-info-place">
                    {t(place.key, place.vars)}
                </Row>
                <Row label={t("library.materials.info.row.state")} testId="material-info-state">
                    <Tag tone={form.warn ? "warning" : "neutral"}>
                        {size ? t("library.materials.info.stateWithSize", { state: formWord, size }) : formWord}
                    </Tag>
                </Row>
                {linked > 0 ? (
                    <Row label={t("library.materials.info.row.linked")}>
                        {tc("library.materials.linkedFiles", linked)}
                    </Row>
                ) : null}
            </BlockRows>
        </SectionBlock>
    );
}
