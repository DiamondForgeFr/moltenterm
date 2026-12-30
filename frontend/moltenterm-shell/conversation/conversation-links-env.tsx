// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// What the links of the conversation read and open (FR-CONV-009, #3172), in a context of its own: when a pull request
// merges, only the links draw again, not the Markdown around them. The app provides it (conversation-links-provider.tsx); the
// preview and the tests give theirs, and without one a link knows no project and opens no file.

import { createContext, KeyboardEvent, MouseEvent, useContext } from "react";
import type { FileTarget, LinkProject, ProjectThing } from "./conversation-links";

export type LinkGesture = MouseEvent | KeyboardEvent;

export type ConversationLinks = {
    project?: LinkProject;
    openThing?: (thing: ProjectThing, gesture: LinkGesture) => void;
    openFile?: (target: FileTarget) => void;
};

const NoLinks: ConversationLinks = {};

export const ConversationLinksContext = createContext<ConversationLinks>(NoLinks);

export function useConversationLinks(): ConversationLinks {
    return useContext(ConversationLinksContext);
}
