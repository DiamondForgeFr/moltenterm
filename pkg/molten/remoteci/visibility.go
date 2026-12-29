// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package remoteci

import (
	"context"
	"encoding/json"
	"strings"
)

// Whether the project's repository is public (FR-MC-050): a public repository has standard remote CI minutes without a
// limit, a private one has them billed, so where the local CI's jobs go by default follows it.

const (
	VisibilityPublic   = "public"
	VisibilityPrivate  = "private"
	VisibilityInternal = "internal"
)

// RepoVisibility reads the repository's visibility through the developer's gh: VisibilityPublic, VisibilityPrivate or
// VisibilityInternal. A failure is the reason gh could not answer.
func RepoVisibility(ctx context.Context, gh Gh, repo string) (string, *Reason) {
	if ownerRepo(repo) == "" {
		reason := makeReason(ReasonNoRepo)
		return "", &reason
	}
	out, err := gh(ctx, "api", "repos/{owner}/{repo}")
	if err != nil {
		reason := classify(err)
		return "", &reason
	}
	var info struct {
		Visibility string `json:"visibility"`
		Private    *bool  `json:"private"`
	}
	if json.Unmarshal(out, &info) == nil {
		switch visibility := strings.ToLower(info.Visibility); visibility {
		case VisibilityPublic, VisibilityPrivate, VisibilityInternal:
			return visibility, nil
		}
		if info.Private != nil && *info.Private {
			return VisibilityPrivate, nil
		}
		if info.Private != nil {
			return VisibilityPublic, nil
		}
	}
	reason := makeReason(ReasonUnreachable)
	return "", &reason
}
