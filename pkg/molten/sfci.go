// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package molten

import (
	"encoding/json"
	"fmt"
	"path/filepath"
	"strings"
)

// What a SaaSFoundryAI project says of its local CI (SaasFoundryAI#1456, FR-MC-049). MoltenTerm only reads these keys and
// never writes them: SaaSFoundryAI says where the jobs may go, MoltenTerm decides when this computer is loaded.

const (
	// SfCiOverflowGithub is ci.overflow.to for the repository's own runners, the only target SaaSFoundryAI accepts until it
	// declares machines (SaasFoundryAI#1415).
	SfCiOverflowGithub = "github"
	// SfCiOverflowLoaded is ci.overflow.when: the jobs may go elsewhere while this computer is loaded.
	SfCiOverflowLoaded = "loaded"
)

// SfCiOverflow is the ci.overflow block of `.saasfoundry.json`.
type SfCiOverflow struct {
	To   string `json:"to"`
	When string `json:"when"`
}

// SaaSFoundryCiOverflow is the overflow the project's manifest declares, and false when it declares none or one that does
// not hold. A value SaaSFoundryAI itself refuses (a machine label, a target in capitals, another condition) reads as none,
// as it does there: the jobs then stay on this computer rather than go where the developer did not mean.
func SaaSFoundryCiOverflow(dir string) (SfCiOverflow, bool) {
	var manifest sfCiManifest
	found, err := readJsonFile(filepath.Join(dir, ProjectSaaSFoundryFile), &manifest)
	if !found || err != nil {
		return SfCiOverflow{}, false
	}
	return manifest.overflow()
}

// SaaSFoundryCiOverflowOnTrunk is ci.overflow as the project's working branch holds it on origin, never as a checkout
// has it (#2980): a branch that could turn the switch on could also send its jobs to a remote CI it changed. The working
// branch is git's alone (origin/HEAD, or a branch of the repository under a usual trunk name, DetectTrunk), never one a
// checkout names or has checked out, and a plain branch name, never a revision (develop~200). The manifest on origin
// must name that same branch.
//
// trunk is that branch, empty when there is none. The overflow is zero when it is off. err: the manifest on origin could
// not be read, so whether the overflow is on is not known; the caller runs every job here and asks for no trust again.
func SaaSFoundryCiOverflowOnTrunk(git GitQuery) (SfCiOverflow, string, error) {
	on, err := SaaSFoundryCiOnTrunk(git)
	return on.Overflow, on.Trunk, err
}

// SfCiTrunk is what the working branch on origin says of the project's harness and of its CI.
type SfCiTrunk struct {
	// Trunk is that branch, empty when git names none.
	Trunk string
	// Manifest: the working branch holds a .saasfoundry.json, so the project's harness is SaaSFoundryAI and its ci.overflow,
	// not the repository's visibility, decides where its jobs may go (FR-MC-050).
	Manifest bool
	// Overflow is zero when it is off.
	Overflow SfCiOverflow
}

// SaaSFoundryCiOnTrunk reads what SaaSFoundryCiOverflowOnTrunk reads, and says whether the manifest is there at all. err is
// the same: the manifest on origin could not be read.
func SaaSFoundryCiOnTrunk(git GitQuery) (SfCiTrunk, error) {
	trunk, from := DetectTrunk(git)
	if trunk == "" || (from != BranchFromOriginHead && from != BranchFromRepository) {
		return SfCiTrunk{}, nil
	}
	if checked, ok := git("check-ref-format", "--branch", trunk); !ok || checked != trunk || strings.HasPrefix(trunk, "-") {
		return SfCiTrunk{}, nil
	}
	ref := "refs/remotes/origin/" + trunk
	target, ok := git("for-each-ref", "--format=%(objectname)", ref)
	if !ok {
		return SfCiTrunk{Trunk: trunk}, fmt.Errorf("%s could not be read", ref)
	}
	if target == "" {
		return SfCiTrunk{}, nil
	}
	// --full-tree: from a project in a subfolder of the repository, the manifest is still the repository's own.
	listed, ok := git("ls-tree", "--full-tree", "--name-only", ref, "--", ProjectSaaSFoundryFile)
	if !ok {
		return SfCiTrunk{Trunk: trunk}, fmt.Errorf("the files of %s could not be listed", ref)
	}
	if listed == "" {
		return SfCiTrunk{Trunk: trunk}, nil
	}
	data, ok := git("show", ref+":"+ProjectSaaSFoundryFile)
	if !ok {
		return SfCiTrunk{Trunk: trunk, Manifest: true}, fmt.Errorf("%s of %s could not be read", ProjectSaaSFoundryFile, ref)
	}
	rtn := SfCiTrunk{Trunk: trunk, Manifest: true}
	var manifest sfCiManifest
	if json.Unmarshal([]byte(data), &manifest) != nil {
		return rtn, nil
	}
	if manifest.Workflow.WorkingBranch != "" && manifest.Workflow.WorkingBranch != trunk {
		return rtn, nil
	}
	if overflow, ok := manifest.overflow(); ok {
		rtn.Overflow = overflow
	}
	return rtn, nil
}

type sfCiManifest struct {
	Workflow struct {
		WorkingBranch string `json:"workingBranch"`
	} `json:"workflow"`
	Ci *struct {
		Overflow json.RawMessage `json:"overflow"`
	} `json:"ci"`
}

func (m sfCiManifest) overflow() (SfCiOverflow, bool) {
	if m.Ci == nil || len(m.Ci.Overflow) == 0 {
		return SfCiOverflow{}, false
	}
	var overflow SfCiOverflow
	if json.Unmarshal(m.Ci.Overflow, &overflow) != nil {
		return SfCiOverflow{}, false
	}
	if overflow.To != SfCiOverflowGithub || overflow.When != SfCiOverflowLoaded {
		return SfCiOverflow{}, false
	}
	return overflow, true
}

// SaaSFoundryLocalCiStatuses is workflow.localCi.requiredStatuses of the project's manifest (`local-<job>`), and whether
// the manifest declares the list at all: an empty list declared is a project with no local CI gate.
func SaaSFoundryLocalCiStatuses(dir string) ([]string, bool) {
	var manifest struct {
		Workflow *struct {
			LocalCi *struct {
				RequiredStatuses *[]string `json:"requiredStatuses"`
			} `json:"localCi"`
		} `json:"workflow"`
	}
	found, err := readJsonFile(filepath.Join(dir, ProjectSaaSFoundryFile), &manifest)
	if !found || err != nil || manifest.Workflow == nil || manifest.Workflow.LocalCi == nil || manifest.Workflow.LocalCi.RequiredStatuses == nil {
		return nil, false
	}
	var statuses []string
	for _, status := range *manifest.Workflow.LocalCi.RequiredStatuses {
		if status = strings.TrimSpace(status); status != "" {
			statuses = append(statuses, status)
		}
	}
	return statuses, true
}
