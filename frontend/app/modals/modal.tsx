// Copyright 2025, Command Line Inc.
// SPDX-License-Identifier: Apache-2.0

import { Button } from "@/app/element/button";
import { cn } from "@/util/util";
import clsx from "clsx";
import { forwardRef } from "react";
import ReactDOM from "react-dom";
import { useT } from "../../moltenterm-shell/i18n/i18n"; // MOLTENTERM-PATCH (#623)
import { GlowRing } from "../../moltenterm-shell/suite/suite"; // MOLTENTERM-PATCH (#905)

import "./modal.scss";

interface ModalProps {
    children?: React.ReactNode;
    okLabel?: string;
    cancelLabel?: string;
    className?: string;
    onClickBackdrop?: () => void;
    onOk?: () => void;
    onCancel?: () => void;
    onClose?: () => void;
    okDisabled?: boolean;
    cancelDisabled?: boolean;
    // MOLTENTERM-PATCH (#905): every open dialog carries the suite's turning light; opt out only for a dialog stacked
    // over another lit one, with the reason at the call site.
    noGlow?: boolean;
}

// MOLTENTERM-PATCH (#905): the marker of the suite's dialog frame (DialogFrameClass); modal.scss draws it for Wave.
const SuiteFrameClass = "molten-dialog-frame";

const Modal = forwardRef<HTMLDivElement, ModalProps>(
    (
        {
            children,
            className,
            cancelLabel,
            okLabel,
            onCancel,
            onOk,
            onClose,
            onClickBackdrop,
            okDisabled,
            cancelDisabled,
            noGlow, // MOLTENTERM-PATCH (#905)
        }: ModalProps,
        ref
    ) => {
        const renderBackdrop = (onClick) => <div className="modal-backdrop" onClick={onClick}></div>;

        const renderFooter = () => {
            return onOk || onCancel;
        };

        const renderModal = () => (
            <div className="modal-wrapper">
                {renderBackdrop(onClickBackdrop)}
                <div ref={ref} className={clsx(`modal`, SuiteFrameClass, className)}>
                    {noGlow ? null : <GlowRing on />}
                    <Button
                        className="grey ghost modal-close-btn"
                        onClick={onClose}
                        aria-label="Close (ESC)" // MOLTENTERM-PATCH (#2661): the suite's tip, not a native title
                        data-tip="Close (ESC)"
                    >
                        <i className="fa-sharp fa-solid fa-xmark"></i>
                    </Button>
                    <div className="content-wrapper">
                        <ModalContent>{children}</ModalContent>
                    </div>
                    {renderFooter() && (
                        <ModalFooter
                            onCancel={onCancel}
                            onOk={onOk}
                            cancelLabel={cancelLabel}
                            okLabel={okLabel}
                            okDisabled={okDisabled}
                            cancelDisabled={cancelDisabled}
                        />
                    )}
                </div>
            </div>
        );

        return ReactDOM.createPortal(renderModal(), document.getElementById("main"));
    }
);

interface ModalContentProps {
    children: React.ReactNode;
}

function ModalContent({ children }: ModalContentProps) {
    return <div className="modal-content">{children}</div>;
}

interface ModalFooterProps {
    okLabel?: string;
    cancelLabel?: string;
    onOk?: () => void;
    onCancel?: () => void;
    okDisabled?: boolean;
    cancelDisabled?: boolean;
}

const ModalFooter = ({
    onCancel,
    onOk,
    cancelLabel, // MOLTENTERM-PATCH (#623): the defaults below are keys
    okLabel,
    okDisabled,
    cancelDisabled,
}: ModalFooterProps) => {
    const t = useT(); // MOLTENTERM-PATCH (#623)
    return (
        <footer className="modal-footer">
            {onCancel && (
                <Button className="grey ghost" onClick={onCancel} disabled={cancelDisabled}>
                    {cancelLabel ?? t("common.cancel")}
                </Button>
            )}
            {onOk && (
                <Button onClick={onOk} disabled={okDisabled}>
                    {okLabel ?? t("common.ok")}
                </Button>
            )}
        </footer>
    );
};

interface FlexiModalProps {
    children?: React.ReactNode;
    className?: string;
    onClickBackdrop?: () => void;
}

interface FlexiModalComponent extends React.ForwardRefExoticComponent<
    FlexiModalProps & React.RefAttributes<HTMLDivElement>
> {
    Content: typeof ModalContent;
    Footer: typeof ModalFooter;
}

const FlexiModal = forwardRef<HTMLDivElement, FlexiModalProps>(
    ({ children, className, onClickBackdrop }: FlexiModalProps, ref) => {
        const renderBackdrop = (onClick: () => void) => <div className="modal-backdrop" onClick={onClick}></div>;

        const renderModal = () => (
            <div className="modal-wrapper">
                {renderBackdrop(onClickBackdrop)}
                {/* MOLTENTERM-PATCH (#905): the suite's dialog frame and its turning light */}
                <div className={cn("modal pt-6 px-4 pb-4", SuiteFrameClass, className)} ref={ref}>
                    <GlowRing on />
                    {children}
                </div>
            </div>
        );

        return ReactDOM.createPortal(renderModal(), document.getElementById("main")!);
    }
);

(FlexiModal as FlexiModalComponent).Content = ModalContent;
(FlexiModal as FlexiModalComponent).Footer = ModalFooter;

export { FlexiModal, Modal };
