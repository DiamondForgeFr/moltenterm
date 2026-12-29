// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package remoteci

import (
	"context"
	"errors"
	"testing"
)

func visibilityGh(answer string, err error) Gh {
	return func(ctx context.Context, args ...string) ([]byte, error) {
		if len(args) != 2 || args[0] != "api" || args[1] != "repos/{owner}/{repo}" {
			return nil, errors.New("unexpected gh call")
		}
		return []byte(answer), err
	}
}

// FR-MC-050: the repository's visibility is what GitHub says of it, whichever of its two fields says it.
func TestRepoVisibilityIsWhatGithubSays(t *testing.T) {
	t.Parallel()
	cases := map[string]struct {
		answer string
		want   string
	}{
		"public":              {`{"visibility":"public","private":false}`, VisibilityPublic},
		"private":             {`{"visibility":"private","private":true}`, VisibilityPrivate},
		"internal":            {`{"visibility":"internal","private":true}`, VisibilityInternal},
		"capitals":            {`{"visibility":"PUBLIC"}`, VisibilityPublic},
		"only the flag":       {`{"private":true}`, VisibilityPrivate},
		"only the flag, open": {`{"private":false}`, VisibilityPublic},
	}
	for name, tc := range cases {
		t.Run(name, func(t *testing.T) {
			t.Parallel()
			got, reason := RepoVisibility(context.Background(), visibilityGh(tc.answer, nil), "acme/app")
			if reason != nil || got != tc.want {
				t.Fatalf("got %q, %+v", got, reason)
			}
		})
	}
}

// Without an answer there is no visibility: the caller keeps its jobs on this computer.
func TestRepoVisibilityWithoutAnAnswerSaysWhy(t *testing.T) {
	t.Parallel()
	cases := map[string]struct {
		gh   Gh
		repo string
		code string
	}{
		"gh missing":    {visibilityGh("", errors.New("gh is not installed")), "acme/app", ReasonNoGh},
		"signed out":    {visibilityGh("", errors.New("To get started with GitHub CLI, please run:  gh auth login")), "acme/app", ReasonLoggedOut},
		"unreachable":   {visibilityGh("", errors.New("dial tcp: no route to host")), "acme/app", ReasonUnreachable},
		"not json":      {visibilityGh("<html>", nil), "acme/app", ReasonUnreachable},
		"nothing in it": {visibilityGh("{}", nil), "acme/app", ReasonUnreachable},
		"no repository": {visibilityGh(`{"visibility":"public"}`, nil), "", ReasonNoRepo},
	}
	for name, tc := range cases {
		t.Run(name, func(t *testing.T) {
			t.Parallel()
			got, reason := RepoVisibility(context.Background(), tc.gh, tc.repo)
			if got != "" || reason == nil || reason.Code != tc.code {
				t.Fatalf("got %q, %+v, want %s", got, reason, tc.code)
			}
		})
	}
}
