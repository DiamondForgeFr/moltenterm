// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package cmd

import (
	"strings"
	"testing"
)

// FR-MC-050: `molten ci placement` prints English, one line per job, and the default the jobs take.
func TestMoltenCiPlacementsPrintEachJobWhereItGoes(t *testing.T) {
	t.Parallel()
	placements := moltenCiPlacements{
		Default:    "visibility",
		Visibility: "public",
		Jobs: []moltenCiPlacementJob{
			{Name: "gotest", Effective: "remote", Source: "visibility", Note: "the repository is public: on the remote CI"},
			{Name: "lint", Effective: "local", Source: "noremotejobs", Note: "no remote job runs this job's commands"},
			{Name: "gold", Effective: "local", Source: "needscomputer", Note: "this job needs this computer", NeedsComputer: true,
				InCheckout: &moltenCiPlacementCheckout{Placement: "remote", Note: "in this checkout the job is placed remote: runs apply it once it is in /p/app"}},
		},
	}
	got := formatMoltenCiPlacements(placements)
	want := []string{
		"default: by the repository's visibility, which is public: jobs with remote jobs go to the remote CI",
		"  gotest  remote  the repository is public: on the remote CI",
		"  lint    local   no remote job runs this job's commands",
		"  gold    local   this job needs this computer",
		"                  in this checkout the job is placed remote: runs apply it once it is in /p/app",
	}
	if strings.Join(got, "\n") != strings.Join(want, "\n") {
		t.Fatalf("got:\n%s\nwant:\n%s", strings.Join(got, "\n"), strings.Join(want, "\n"))
	}
}

func TestMoltenCiPlacementsSayWhatDecidesTheDefault(t *testing.T) {
	t.Parallel()
	cases := map[string]struct {
		placements moltenCiPlacements
		want       string
	}{
		"SaaSFoundryAI, ci.overflow": {moltenCiPlacements{Default: "saasfoundry", Overflow: true}, "ci.overflow of the working branch on origin lets jobs with remote jobs go to the remote CI while this computer is loaded"},
		"SaaSFoundryAI, none":        {moltenCiPlacements{Default: "saasfoundry"}, "this computer (the working branch on origin declares no ci.overflow)"},
		"private":                    {moltenCiPlacements{Default: "visibility", Visibility: "private"}, "which is not public: jobs with remote jobs go to the remote CI while this computer is loaded"},
		"unread":                     {moltenCiPlacements{Default: "visibility"}, "which has not been read: this computer unless gh says otherwise"},
	}
	for name, tc := range cases {
		if got := formatMoltenCiPlacementDefault(tc.placements); !strings.Contains(got, tc.want) || !strings.HasPrefix(got, "default: ") {
			t.Errorf("%s: %q", name, got)
		}
	}
}

func TestMoltenCiPlacementResultsSayWhatChanged(t *testing.T) {
	t.Parallel()
	file := "/p/.molten/project.json"
	cases := map[string]struct {
		result moltenCiPlacementResult
		want   []string
	}{
		"placed": {
			moltenCiPlacementResult{Job: "gotest", Placement: "remote", Changed: true, File: file},
			[]string{"gotest is placed remote (" + file + ")"},
		},
		"placed already": {
			moltenCiPlacementResult{Job: "gotest", Placement: "remote", File: file},
			[]string{"gotest is placed remote already"},
		},
		"default": {
			moltenCiPlacementResult{Job: "gotest", Changed: true, File: file},
			[]string{"gotest has no placement of its own any more: the project's default applies (" + file + ")"},
		},
		"default already": {
			moltenCiPlacementResult{Job: "gotest", File: file},
			[]string{"gotest has no placement of its own already: the project's default applies"},
		},
		"a worktree's file": {
			moltenCiPlacementResult{Job: "gotest", Placement: "local", Changed: true, File: "/wt/.molten/project.json", Folder: "/p/app", Untrusted: map[string]any{"hash": "h"}},
			[]string{
				"gotest is placed local (/wt/.molten/project.json)",
				"this is a worktree's file: runs read /p/app, so they apply it once it is in that folder",
				"once it is in /p/app, the pipeline's commands are not trusted as the file says them: the developer approves them in MoltenTerm (Approve the commands) before `molten ci run` starts",
			},
		},
		"the project folder's file": {
			moltenCiPlacementResult{Job: "gotest", Placement: "local", Changed: true, File: file, Folder: "/p", InProject: true},
			[]string{"gotest is placed local (" + file + ")"},
		},
		"warnings and trust": {
			moltenCiPlacementResult{Job: "gotest", Placement: "loaded", Changed: true, File: file, Warnings: []string{"ci.jobs[0] (gotest): remotejobs names a job"}, Untrusted: map[string]any{"hash": "h"}},
			[]string{
				"gotest is placed loaded (" + file + ")",
				"warning: ci.jobs[0] (gotest): remotejobs names a job",
				"the pipeline's commands are not trusted as they are now: nothing runs until the developer approves them in MoltenTerm (Approve the commands), then run `molten ci run`",
			},
		},
	}
	for name, tc := range cases {
		if got := formatMoltenCiPlacementResult(tc.result); strings.Join(got, "\n") != strings.Join(tc.want, "\n") {
			t.Errorf("%s:\n%s", name, strings.Join(got, "\n"))
		}
	}
}

// A word that is no placement is refused before wavesrv is asked, and names the ones there are.
func TestMoltenCiPlacementRefusesAnUnknownWord(t *testing.T) {
	t.Parallel()
	err := moltenCiPlacementSet("gotest", "sometimes")
	if err == nil || !strings.Contains(err.Error(), "a placement is one of local, remote, loaded, default") {
		t.Fatalf("%v", err)
	}
}
