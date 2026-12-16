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
	var manifest struct {
		Ci *struct {
			Overflow json.RawMessage `json:"overflow"`
		} `json:"ci"`
	}
	found, err := readJsonFile(filepath.Join(dir, ProjectSaaSFoundryFile), &manifest)
	if !found || err != nil || manifest.Ci == nil || len(manifest.Ci.Overflow) == 0 {
		return SfCiOverflow{}, false
	}
	var overflow SfCiOverflow
	if json.Unmarshal(manifest.Ci.Overflow, &overflow) != nil {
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
