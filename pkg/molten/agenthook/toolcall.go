// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package agenthook

import (
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
)

// A tool call, told from another by what it runs (#3203). Claude Code gives its PermissionRequest hook no id of the call it
// asks about, but the tool's name and input are the same in the hook that reports the call's end: a digest of the two
// matches them. Two calls that are word for word the same have the same digest: the reader counts them.

const toolCallKeyBytes = 16

// ToolCallKey is that digest, "" for a call without a name. input is the decoded tool_input.
func ToolCallKey(name string, input map[string]any) string {
	digest, ok := toolInputDigest(input)
	if !ok {
		return ""
	}
	return toolCallKeyOf(name, digest)
}

func toolCallKeyOf(name string, inputDigest string) string {
	if name == "" || inputDigest == "" {
		return ""
	}
	sum := sha256.Sum256([]byte(name + "\x00" + inputDigest))
	return hex.EncodeToString(sum[:toolCallKeyBytes])
}

// toolInputDigest writes the input again before it is hashed: the order of its keys and its spaces are not the call's.
func toolInputDigest(input map[string]any) (string, bool) {
	data, err := json.Marshal(input)
	if err != nil {
		return "", false
	}
	sum := sha256.Sum256(data)
	return string(sum[:]), true
}

// toolCall is the call a PostToolUse, or a PostToolUseFailure, reports the end of; "" for any other event. Claude Code only:
// no other agent's requests are matched with it.
func (input HookInput) toolCall(agent string) string {
	if agent != claudeAgentId || (input.HookEventName != HookEventPostToolUse && input.HookEventName != HookEventPostToolUseFailed) {
		return ""
	}
	return toolCallKeyOf(input.ToolName, input.toolInputDigest)
}
