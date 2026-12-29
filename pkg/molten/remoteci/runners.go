// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package remoteci

import (
	"context"
	"encoding/json"
	"fmt"
	"slices"
	"strings"
)

// The runners GitHub lists for the project's repository (#2982, FR-MC-051), through the developer's own gh: the state of
// the machine the project lends to its remote CI. MoltenTerm holds no token of the runner and reaches nothing but GitHub's
// answer, which lists a repository's runners to its administrators only.

// The state of a project's runner as GitHub gives it. RunnerUnknown is no answer, and is treated as offline: nothing is
// handed to a machine whose state is not known.
const (
	RunnerOnline  = "online"
	RunnerBusy    = "busy"
	RunnerOffline = "offline"
	RunnerUnknown = "unknown"

	// ReasonNoAdmin: GitHub does not list this repository's runners to the developer's account (it needs the admin role).
	ReasonNoAdmin = "noAdmin"

	runnersPerPage = 100
	// The pages read before the state is called unknown: a repository has a few runners, and a thousand is no project's own.
	runnersMaxPages = 10
)

// Runner is one self-hosted runner of the repository, as GitHub lists it.
type Runner struct {
	Id     int64    `json:"id"`
	Name   string   `json:"name"`
	Status string   `json:"status"`
	Busy   bool     `json:"busy"`
	Labels []string `json:"labels"`
}

type apiRunner struct {
	Id     int64  `json:"id"`
	Name   string `json:"name"`
	Status string `json:"status"`
	Busy   bool   `json:"busy"`
	Labels []struct {
		Name string `json:"name"`
	} `json:"labels"`
}

type apiRunners struct {
	TotalCount int         `json:"total_count"`
	Runners    []apiRunner `json:"runners"`
}

// classifyRunners says why gh could not list the runners: what classify says, and the refusal of an account that is no
// administrator of the repository, which GitHub words as a 403 or hides as a 404.
func classifyRunners(err error) Reason {
	msg := strings.ToLower(err.Error())
	if strings.Contains(msg, "rate limit") || strings.Contains(msg, "http 429") {
		return classify(err)
	}
	if strings.Contains(msg, "http 403") || strings.Contains(msg, "http 404") || strings.Contains(msg, "admin rights") || strings.Contains(msg, "resource not accessible") {
		return makeReason(ReasonNoAdmin)
	}
	return classify(err)
}

// RepoRunners lists the runners of the project's repository. A failure is the reason gh could not answer; a repository whose
// runners are not listed to the developer's account is ReasonNoAdmin, and the state of its runners is not known.
func RepoRunners(ctx context.Context, gh Gh, repo string) ([]Runner, *Reason) {
	if ownerRepo(repo) == "" {
		reason := makeReason(ReasonNoRepo)
		return nil, &reason
	}
	rtn := []Runner{}
	for page := 1; page <= runnersMaxPages; page++ {
		out, err := gh(ctx, "api", fmt.Sprintf("repos/{owner}/{repo}/actions/runners?per_page=%d&page=%d", runnersPerPage, page))
		if err != nil {
			reason := classifyRunners(err)
			return nil, &reason
		}
		var listed apiRunners
		if json.Unmarshal(out, &listed) != nil {
			reason := makeReason(ReasonUnreachable)
			return nil, &reason
		}
		for _, runner := range listed.Runners {
			one := Runner{Id: runner.Id, Name: runner.Name, Status: strings.ToLower(runner.Status), Busy: runner.Busy}
			for _, label := range runner.Labels {
				one.Labels = append(one.Labels, label.Name)
			}
			rtn = append(rtn, one)
		}
		if len(rtn) >= listed.TotalCount || len(listed.Runners) == 0 {
			return rtn, nil
		}
	}
	// Past the pages read, a runner may be where nothing looked: the state is not known.
	reason := makeReason(ReasonUnreachable)
	return nil, &reason
}

// RunnerLabelState is the state of a label among the runners listed: the machines that carry it, and what they say. Online:
// one of them is online and free. Busy: some are online and all of those have a job. Offline: none is online, or none
// carries the label (Registered tells which).
type RunnerLabelState struct {
	State      string
	Registered int
	Online     int
}

// StateOfLabel reads the state of a project's label among a repository's runners (GitHub's labels have no case).
func StateOfLabel(runners []Runner, label string) RunnerLabelState {
	rtn := RunnerLabelState{State: RunnerOffline}
	free := false
	for _, runner := range runners {
		if !slices.ContainsFunc(runner.Labels, func(own string) bool { return strings.EqualFold(own, label) }) {
			continue
		}
		rtn.Registered++
		if runner.Status != "online" {
			continue
		}
		rtn.Online++
		if !runner.Busy {
			free = true
		}
	}
	switch {
	case free:
		rtn.State = RunnerOnline
	case rtn.Online > 0:
		rtn.State = RunnerBusy
	}
	return rtn
}

// Ready: the machine can take a job now or soon: online, free or busy. Offline and unknown are not, and nothing is handed
// to them.
func Ready(state string) bool {
	return state == RunnerOnline || state == RunnerBusy
}

// RanOn tells whether the job asked for a runner that carries the label.
func (j CommitJob) RanOn(label string) bool {
	return label != "" && slices.ContainsFunc(j.Labels, func(own string) bool { return strings.EqualFold(own, label) })
}

// RunnerOf is the one of the labels that every job ran on, empty when the jobs ran elsewhere or on different machines: a
// verdict is named by a project's machine only when all of it came from there.
func RunnerOf(jobs []CommitJob, labels []string) string {
	if len(jobs) == 0 {
		return ""
	}
	for _, label := range labels {
		if !slices.ContainsFunc(jobs, func(job CommitJob) bool { return !job.RanOn(label) }) {
			return label
		}
	}
	return ""
}
