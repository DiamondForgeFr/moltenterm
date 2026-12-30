// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The picture of a comment at its full size (FR-CONV-007, #3166): what a click on its small picture opens, in the shell's
// dialog, with the comment under the title. Loaded when one is first clicked.

import { useEffect, useState } from "react";
import { CompanionImage, imageSource } from "../companion/companion-tips-model";
import { DialogFrame } from "../dialog-frame";
import { useT } from "../i18n/i18n";
import { MoltenButton } from "../suite/button";
import { DominoLoader } from "../suite/suite";
import type { RequestPicture, RequestsEnv } from "./request-context";

export function PictureDialog({
    picture,
    load,
    onClose,
}: {
    picture: RequestPicture;
    load: RequestsEnv["picture"];
    onClose: () => void;
}) {
    const t = useT();
    const [image, setImage] = useState<CompanionImage>(undefined);
    const { id, n, comment } = picture;
    useEffect(() => {
        let gone = false;
        const found = load == null ? Promise.resolve(null) : load(id, n);
        found.then(
            (read) => !gone && setImage(read?.data ? read : null),
            () => !gone && setImage(null)
        );
        return () => {
            gone = true;
        };
    }, [load, id, n]);
    return (
        <DialogFrame
            role="conversation-request-picture"
            title={t("conversation.request.picture.title", { n })}
            subtitle={comment || undefined}
            subtitleWraps
            widthClass="w-fit min-w-[360px]"
            onEscape={onClose}
            onBackdrop={onClose}
            buttons={
                <MoltenButton type="button" variant="secondary" onClick={onClose} autoFocus>
                    {t("common.close")}
                </MoltenButton>
            }
        >
            {image == null ? (
                <div className="text-muted" data-testid="conversation-request-picture-none">
                    {image === undefined ? (
                        <>
                            <DominoLoader className="mr-1.5" />
                            {t("common.loading")}
                        </>
                    ) : (
                        t("conversation.request.picture.gone")
                    )}
                </div>
            ) : (
                <img
                    src={imageSource(image)}
                    alt={t("conversation.request.picture.title", { n })}
                    className="block max-w-none self-start"
                    data-testid="conversation-request-picture"
                />
            )}
        </DialogFrame>
    );
}
