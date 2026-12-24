// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The card the "+" of the message field opens (FR-CONV-003, #3070), after the mockup of #3067: three rows above the button, each
// with an icon, its name and a short hint. Only drawing: composer-add.tsx hands the click handlers in, since what they start is a
// gesture of the writer. Loaded when the "+" is first clicked.

import { Camera, FileText, Image as ImageIcon } from "lucide-react";
import { useT } from "../../i18n/i18n";
import { MenuPopover } from "../../menu/menu-popover";
import { MoltenButton } from "../../suite/button";

export function AddMenuCard({
    anchor,
    onClose,
    onImage,
    onCapture,
    onFile,
}: {
    anchor: Element;
    onClose: () => void;
    onImage: () => void;
    onCapture: () => void;
    onFile: () => void;
}) {
    const t = useT();
    return (
        <MenuPopover
            anchor={anchor}
            onClose={onClose}
            placement="top-start"
            role="menu"
            ariaLabel={t("conversation.composer.addMenu")}
            focusManaged
            className="mt-composer-menu"
        >
            <MoltenButton
                type="button"
                variant="ghost"
                role="menuitem"
                className="mt-composer-menu-item"
                onClick={onImage}
                data-testid="composer-add-image"
            >
                <ImageIcon size={16} aria-hidden />
                <span className="mt-composer-menu-label">{t("conversation.composer.addImage")}</span>
                <span className="mt-composer-menu-hint">{t("conversation.composer.addImageHint")}</span>
            </MoltenButton>
            <MoltenButton
                type="button"
                variant="ghost"
                role="menuitem"
                className="mt-composer-menu-item"
                onClick={onCapture}
                data-testid="composer-add-capture"
            >
                <Camera size={16} aria-hidden />
                <span className="mt-composer-menu-label">{t("conversation.composer.addCapture")}</span>
                <span className="mt-composer-menu-hint">{t("conversation.composer.addCaptureHint")}</span>
            </MoltenButton>
            <MoltenButton
                type="button"
                variant="ghost"
                role="menuitem"
                className="mt-composer-menu-item"
                onClick={onFile}
                data-testid="composer-add-file"
            >
                <FileText size={16} aria-hidden />
                <span className="mt-composer-menu-label">{t("conversation.composer.addFile")}</span>
                <span className="mt-composer-menu-hint">{t("conversation.composer.addFileHint")}</span>
            </MoltenButton>
        </MenuPopover>
    );
}
