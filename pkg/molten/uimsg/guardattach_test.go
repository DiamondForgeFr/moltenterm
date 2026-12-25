// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package uimsg_test

// The results of the conversation view's attachments (#3070): a refusal carries a machine code in Reason, and the sentence is
// the sibling MessageText the message field words. In a file of its own so that the long list in guard_test.go keeps its
// alignment.
func init() {
	for field, why := range map[string]string{
		"termupdate.ConversationFile.Reason":        "a code (MentionReason...) the message field's @ list words under composer.mention.* (#3070)",
		"termupdate.ConversationFilesResult.Reason": "a code (AttachReason...), the message field words the refusal from MessageText (#3070)",
		"termupdate.ConversationSlashResult.Reason": "a code (AttachReason...), the message field words the refusal from MessageText (#3070)",
		"convimage.StageResult.Reason":              "a code (Reason...), the message field words the refusal from MessageText (#3070)",
	} {
		englishFields[field] = why
	}
}
