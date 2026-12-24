// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The "+" of the message field's foot (FR-CONV-003, AC-7, AC-9, #3070) and the menu it opens: an image from a file, a capture of
// the browser panel's page, and a project file for an "@". What reads a file, takes a picture of a page or lists the project's
// files is the model's ...FromGesture, called from a click or a change of the writer, in a handler of this file
// (composer-guard.test.ts): nothing here runs it from an effect. The menu itself is drawn by composer-add-menu.tsx, loaded when
// the "+" is first clicked.

import { Plus } from "lucide-react";
import { lazy, Suspense, useRef, useState } from "react";
import { useT } from "../../i18n/i18n";
import { MoltenButton } from "../../suite/button";
import type { ComposerModel } from "./composer-model";

const AddMenuCard = lazy(() => import("./composer-add-menu").then((m) => ({ default: m.AddMenuCard })));

export function AddMenu({ model, focusField }: { model: ComposerModel; focusField: () => void }) {
    const t = useT();
    const [anchor, setAnchor] = useState<HTMLButtonElement>(null);
    const [open, setOpen] = useState(false);
    const input = useRef<HTMLInputElement>(null);
    const onToggleClick = () => setOpen(!open);
    const onCloseMenu = () => setOpen(false);
    const onImageClick = () => {
        setOpen(false);
        input.current?.click();
    };
    const onImagesChange = (e: React.ChangeEvent<HTMLInputElement>) => {
        model.attach.addImagesFromGesture(Array.from(e.target.files ?? []));
        e.target.value = "";
        focusField();
    };
    const onCaptureClick = () => {
        setOpen(false);
        void model.attach.capturePageFromGesture();
        focusField();
    };
    const onFileClick = () => {
        setOpen(false);
        focusField();
        model.attach.openFilesFromGesture();
    };
    return (
        <>
            <MoltenButton
                ref={setAnchor}
                type="button"
                variant="icon"
                className="mt-composer-add"
                active={open}
                aria-haspopup="menu"
                aria-expanded={open}
                aria-label={t("conversation.composer.addMenu")}
                data-tip={t("conversation.composer.addMenu")}
                onClick={onToggleClick}
                data-testid="composer-add"
            >
                <Plus size={18} aria-hidden />
            </MoltenButton>
            <input
                ref={input}
                type="file"
                accept="image/*"
                multiple
                hidden
                tabIndex={-1}
                aria-hidden
                onChange={onImagesChange}
                data-testid="composer-image-input"
            />
            {open && anchor != null ? (
                <Suspense fallback={null}>
                    <AddMenuCard
                        anchor={anchor}
                        onClose={onCloseMenu}
                        onImage={onImageClick}
                        onCapture={onCaptureClick}
                        onFile={onFileClick}
                    />
                </Suspense>
            ) : null}
        </>
    );
}
