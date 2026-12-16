// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package molten

import (
	"encoding/json"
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
// branch is the one the project names (.molten/project.json, then .saasfoundry.json, else git's), and the manifest on
// origin must name that same branch. trunk is that branch, empty when the overflow is off.
func SaaSFoundryCiOverflowOnTrunk(dir string, git GitQuery) (SfCiOverflow, string, bool) {
	trunk := ConfiguredBranches(dir).Trunk
	if trunk == "" {
		trunk, _ = DetectTrunk(git)
	}
	if trunk == "" || strings.HasPrefix(trunk, "-") || strings.ContainsAny(trunk, ": \t\n") {
		return SfCiOverflow{}, "", false
	}
	data, ok := git("show", "refs/remotes/origin/"+trunk+":"+ProjectSaaSFoundryFile)
	if !ok {
		return SfCiOverflow{}, "", false
	}
	var manifest sfCiManifest
	if json.Unmarshal([]byte(data), &manifest) != nil {
		return SfCiOverflow{}, "", false
	}
	if manifest.Workflow.WorkingBranch != "" && manifest.Workflow.WorkingBranch != trunk {
		return SfCiOverflow{}, "", false
	}
	overflow, ok := manifest.overflow()
	if !ok {
		return SfCiOverflow{}, "", false
	}
	return overflow, trunk, true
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
