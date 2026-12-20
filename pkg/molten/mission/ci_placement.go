// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package mission

import (
	"context"
	"fmt"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"time"

	"github.com/wavetermdev/waveterm/pkg/molten"
	"github.com/wavetermdev/waveterm/pkg/molten/remoteci"
	"github.com/wavetermdev/waveterm/pkg/molten/uimsg"
	"github.com/wavetermdev/waveterm/pkg/util/fileutil"
)

// Where each job of the local CI runs (FR-MC-050, DS-MC-033). A job says it itself (`placement`), or takes its project's
// default: in a SaaSFoundryAI project ci.overflow of the working branch on origin decides, in any other the visibility of
// the repository does (a public repository's remote CI costs nothing, a private one's is billed). Whatever either says, a
// job that needs this computer, or that no remote job runs, stays here. What a run adds to that (a loaded computer, a
// commit whose GitHub files were changed) is ci_overflow.go's.

const (
	// How long a read of the repository's visibility is kept: a repository changes it rarely, and each run would ask.
	ciVisibilityTTL = 10 * time.Minute
	// How long a read of the visibility that failed stands for the Remote CI block's poll: gh missing, signed out or out of
	// reach answers the same for minutes, and asking again every minute would only spend the rate limit, as for a runners
	// read GitHub refused (ciRunnersRefusedTTL). A run's placement is not held back by it (repoVisibility).
	ciVisibilityRefusedTTL = 5 * time.Minute

	// Where a job's placement comes from, as `molten ci placement` tells it.
	CiSourceNeedsComputer = "needscomputer"
	CiSourceNoRemoteJobs  = "noremotejobs"
	CiSourcePlacement     = "placement"
	CiSourceOverflow      = "overflow"
	CiSourceVisibility    = "visibility"
	CiSourceUnavailable   = "unavailable"
)

// ciVisibility is a read of the repository's visibility at a time: its value, or why it could not be read.
type ciVisibility struct {
	value  string
	reason *remoteci.Reason
	at     time.Time
}

// ciWhere is where a job is placed before a run's own conditions are looked at: mode is molten.PipelinePlacementLocal,
// Remote or Loaded. place carries the line a job that starts here, or remote, says for itself.
type ciWhere struct {
	mode   string
	source string
	place  ciPlace
	// note and noteText tell the listing why, even when the job says nothing in a run.
	note     string
	noteText *uimsg.Text
}

func hereBy(source string, note string, text *uimsg.Text) ciWhere {
	return ciWhere{mode: molten.PipelinePlacementLocal, source: source, place: ciPlace{place: CiPlaceLocal}, note: note, noteText: text}
}

func hereSaying(source string, why string, text *uimsg.Text) ciWhere {
	return ciWhere{mode: molten.PipelinePlacementLocal, source: source, place: ciPlace{place: CiPlaceLocal, why: why, text: text}, note: strings.TrimPrefix(why, "local: "), noteText: text}
}

// ciDefaults reads what the project's default needs once for a run: the repository's visibility, and only when a job asks.
type ciDefaults struct {
	c          *Ci
	req        ciPlaceAsk
	read       bool
	visibility string
	reason     *remoteci.Reason
}

func (d *ciDefaults) visibilityOf(ctx context.Context) (string, *remoteci.Reason) {
	if !d.read {
		d.visibility, d.reason = d.c.repoVisibility(ctx, d.req.project)
		d.read = true
	}
	return d.visibility, d.reason
}

// of is the default of a job with remote jobs and no placement of its own, in a project that lets its jobs go remote.
func (d *ciDefaults) of(ctx context.Context) ciWhere {
	if d.req.overflow.sf {
		trunk := d.req.overflow.trunk
		return ciWhere{mode: molten.PipelinePlacementLoaded, source: CiSourceOverflow, place: ciPlace{place: CiPlaceRemote},
			note: fmt.Sprintf("ci.overflow of origin/%s: on the remote CI while this computer is loaded", trunk), noteText: uimsg.Make("mission.ci.placement.byOverflow", "trunk", trunk)}
	}
	visibility, reason := d.visibilityOf(ctx)
	switch {
	case reason != nil:
		detail, _ := reason.Describe()
		return hereBy(CiSourceUnavailable, fmt.Sprintf("the repository's visibility could not be read (%s), so the default is this computer", detail),
			uimsg.Make("mission.ci.placement.visibilityUnknown", "detail", detail))
	case visibility == remoteci.VisibilityPublic:
		return ciWhere{mode: molten.PipelinePlacementRemote, source: CiSourceVisibility, place: ciPlace{place: CiPlaceRemote},
			note: "the repository is public: on the remote CI", noteText: uimsg.Make("mission.ci.placement.byPublic")}
	}
	return ciWhere{mode: molten.PipelinePlacementLoaded, source: CiSourceVisibility, place: ciPlace{place: CiPlaceRemote},
		note: "the repository is not public: on the remote CI while this computer is loaded", noteText: uimsg.Make("mission.ci.placement.byPrivate")}
}

// whereOf is the one place that says where a job is placed, in this order: a job that needs this computer, a job no remote
// job runs, a job placed here, a switch that could not be read, a project that lets no job go, the job's own placement, and
// last the project's default.
func (c *Ci) whereOf(ctx context.Context, req ciPlaceAsk, job molten.PipelineJob, defaults *ciDefaults) ciWhere {
	switch {
	case job.NeedsComputer:
		text := uimsg.Make("mission.ci.placement.needsComputer")
		where := hereBy(CiSourceNeedsComputer, "this job needs this computer", text)
		if len(job.RemoteJobs) > 0 || job.MovesRemote() {
			where = hereSaying(CiSourceNeedsComputer, "local: this job needs this computer", text)
		}
		return where
	case len(job.RemoteJobs) == 0:
		return hereBy(CiSourceNoRemoteJobs, "no remote job runs this job's commands", uimsg.Make("mission.ci.placement.noRemoteJobs"))
	case job.Placement == molten.PipelinePlacementLocal:
		return hereSaying(CiSourcePlacement, "local: this job is placed on this computer", uimsg.Make("mission.ci.placement.local"))
	case req.overflow.err != nil:
		detail, trunk := req.overflow.err.Error(), req.overflow.trunk
		return hereSaying(CiSourceUnavailable, fmt.Sprintf("local: whether origin/%s lets the local CI overflow could not be read (%s)", trunk, detail),
			uimsg.Make("mission.ci.overflow.switchUnknown", "trunk", trunk, "detail", detail))
	case req.overflow.to == "" && req.overflow.sf:
		if !job.MovesRemote() {
			return hereBy(CiSourceOverflow, "origin's working branch declares no ci.overflow", uimsg.Make("mission.ci.placement.noOverflowNote"))
		}
		trunk := req.overflow.trunk
		return hereSaying(CiSourceOverflow, fmt.Sprintf("local: origin/%s declares no ci.overflow, so no job goes to the remote CI", trunk),
			uimsg.Make("mission.ci.placement.noOverflow", "trunk", trunk))
	case req.overflow.to == "":
		if !job.MovesRemote() {
			return hereBy(CiSourceUnavailable, "the project's working branch on origin is not known", uimsg.Make("mission.ci.placement.noTrunkNote"))
		}
		return hereSaying(CiSourceUnavailable, "local: the working branch on origin is not known, so no remote run can be compared", uimsg.Make("mission.ci.placement.noTrunk"))
	case job.Placement == molten.PipelinePlacementLoaded:
		return ciWhere{mode: job.Placement, source: CiSourcePlacement, place: ciPlace{place: CiPlaceRemote},
			note: "placed on the remote CI while this computer is loaded", noteText: uimsg.Make("mission.ci.placement.placedLoaded")}
	case job.Placement == molten.PipelinePlacementRemote:
		return ciWhere{mode: job.Placement, source: CiSourcePlacement, place: ciPlace{place: CiPlaceRemote},
			note: "placed on the remote CI", noteText: uimsg.Make("mission.ci.placement.placedRemote")}
	}
	return defaults.of(ctx)
}

// sheetWhere is where a CI job goes once its commands are trusted, and why, for the sheet the developer reviews: the same
// order as whereOf, from what the trusted command and the project's switch say. A job placed nowhere and that no remote job
// runs says nothing. The visibility default is worded as the rule that is trusted, not as the repository's visibility of
// the moment, which a run reads when it starts and which can change: a sheet must not promise what a later run decides.
func sheetWhere(cmd TrustedCommand, overflow ciOverflow) (string, *uimsg.Text) {
	if cmd.Kind != "ci" {
		return "", nil
	}
	jobs := strings.Join(cmd.Remote, ", ")
	trunk := overflow.trunk
	switch {
	case cmd.Pinned:
		return "needs this computer: it always runs here", uimsg.Make("mission.ci.placement.sheet.pinned")
	case len(cmd.Remote) == 0:
		return "", nil
	case cmd.Placement == molten.PipelinePlacementLocal:
		return "placed on this computer: it runs here, and no remote job gives its verdict", uimsg.Make("mission.ci.placement.sheet.local")
	case overflow.err != nil:
		return fmt.Sprintf("runs here: whether origin/%s lets jobs go to the remote CI could not be read, so these remote jobs are not used: %s", trunk, jobs),
			uimsg.Make("mission.ci.placement.sheet.switchUnknown", "trunk", trunk, "jobs", jobs)
	case overflow.to == "" && overflow.sf:
		return fmt.Sprintf("runs here: origin/%s declares no ci.overflow, so these remote jobs are not used: %s", trunk, jobs),
			uimsg.Make("mission.ci.placement.sheet.noOverflow", "trunk", trunk, "jobs", jobs)
	case overflow.to == "":
		return "runs here: the working branch on origin is not known, so these remote jobs are not used: " + jobs,
			uimsg.Make("mission.ci.placement.sheet.noTrunk", "jobs", jobs)
	case cmd.Placement == molten.PipelinePlacementLoaded:
		return "placed on the remote CI while this computer is loaded: these remote jobs then give its verdict: " + jobs,
			uimsg.Make("mission.ci.placement.sheet.loadedPlaced", "jobs", jobs)
	case cmd.Placement == molten.PipelinePlacementRemote:
		return "placed on the remote CI: on every run, these remote jobs give its verdict: " + jobs,
			uimsg.Make("mission.ci.placement.sheet.remotePlaced", "jobs", jobs)
	case overflow.sf:
		return fmt.Sprintf("by ci.overflow of origin/%s: while this computer is loaded, these remote jobs give its verdict: %s", trunk, jobs),
			uimsg.Make("mission.ci.placement.sheet.loadedByOverflow", "trunk", trunk, "jobs", jobs)
	}
	return "by the repository's visibility: on every run when the repository is public, while this computer is loaded when it is not, these remote jobs give its verdict: " + jobs,
		uimsg.Make("mission.ci.placement.sheet.byVisibility", "jobs", jobs)
}

// placeJobs decides where each job of a run starts: remote for a job placed there, or by default, when nothing about this
// run keeps it here, here for every other one. A build's verification and a run the developer chose to run here never go
// remote. A job that goes remote only while this computer is loaded stays here when a heavy-work slot is open, when the
// run holds a place already, or when the developer chose to wait for one. Nor does a job go remote whose commit's GitHub
// files are not the working branch's, since its remote runs nobody trusted, or whose workflow runs an action of the
// repository outside them.
func (c *Ci) placeJobs(ctx context.Context, req ciPlaceAsk, jobs []molten.PipelineJob) map[string]ciPlace {
	rtn := map[string]ciPlace{}
	defaults := &ciDefaults{c: c, req: req}
	workflows := &ciWorkflows{c: c, project: req.project, sha: req.sha}
	decided := map[string]ciPlace{}
	for _, job := range jobs {
		where := c.whereOf(ctx, req, job, defaults)
		if where.mode == molten.PipelinePlacementLocal {
			rtn[job.Name] = where.place
			continue
		}
		key := where.mode + " " + where.source
		place, ok := decided[key]
		if !ok {
			place = c.placeRemoteMode(ctx, req, where)
			decided[key] = place
		}
		if place.place == CiPlaceRemote {
			if outside, isOutside := c.actionsOutside(ctx, req, job, workflows); isOutside {
				rtn[job.Name] = outside
				continue
			}
			// #2982: a job whose remote jobs run on the project's own machine goes there only while GitHub says it is up.
			if idle, isIdle := c.runnerIdle(ctx, req, job, workflows); isIdle {
				rtn[job.Name] = idle
				continue
			}
		}
		rtn[job.Name] = place
	}
	return rtn
}

// placeRemoteMode is where the jobs placed as where says start in this run.
func (c *Ci) placeRemoteMode(ctx context.Context, req ciPlaceAsk, where ciWhere) ciPlace {
	if where.mode == molten.PipelinePlacementLoaded {
		return c.placeRun(ctx, req)
	}
	if where.source == CiSourceVisibility {
		return c.placeAlways(ctx, req, "remote: the repository is public", uimsg.Make("mission.ci.placement.public"))
	}
	return c.placeAlways(ctx, req, "remote: placed on the remote CI", uimsg.Make("mission.ci.placement.remote"))
}

func (c *Ci) knownVisibility(repo string) (ciVisibility, bool) {
	c.lock.Lock()
	defer c.lock.Unlock()
	known, ok := c.visibility[repo]
	return known, ok
}

func (c *Ci) keepVisibility(repo string, value string, reason *remoteci.Reason) {
	c.lock.Lock()
	defer c.lock.Unlock()
	if c.visibility == nil {
		c.visibility = map[string]ciVisibility{}
	}
	c.visibility[repo] = ciVisibility{value: value, reason: reason, at: c.now()}
}

// repoVisibility is the visibility of the project's GitHub repository, through the developer's gh, for a run's placement. A
// read that fails is not held: the next run asks again, since the developer may have fixed gh since, and the job's default is
// this computer meanwhile.
func (c *Ci) repoVisibility(ctx context.Context, project string) (string, *remoteci.Reason) {
	return c.readVisibility(ctx, project, false, false)
}

// polledVisibility is repoVisibility for the Remote CI block's poll: a read that failed stands for ciVisibilityRefusedTTL, so
// that a poll every minute does not ask again for an answer that has not changed. refresh, the panel's own button, asks again
// once ciRunnersMinGap has passed, as it does for the runners.
func (c *Ci) polledVisibility(ctx context.Context, project string, refresh bool) (string, *remoteci.Reason) {
	return c.readVisibility(ctx, project, true, refresh)
}

func (c *Ci) readVisibility(ctx context.Context, project string, holdFailure bool, refresh bool) (string, *remoteci.Reason) {
	repo := c.pinnedRepo(ctx, project)
	if known, ok := c.knownVisibility(repo); ok {
		age := c.now().Sub(known.at)
		switch {
		case known.reason == nil && age < ciVisibilityTTL:
			return known.value, nil
		case known.reason != nil && holdFailure && (age < ciRunnersMinGap || (!refresh && age < ciVisibilityRefusedTTL)):
			return "", known.reason
		}
	}
	value, reason := remoteci.RepoVisibility(ctx, c.remoteGh(project, repo), repo)
	c.keepVisibility(repo, value, reason)
	return value, reason
}

type CiPlacementsRequest struct {
	Dir string `json:"dir"`
	// From is the caller's checkout of the project, one of its worktrees: its pipeline file is the one read. Empty, the
	// project's own.
	From string `json:"from,omitempty"`
}

// checkoutOf is the checkout whose pipeline file a placement is read from or written to: the caller's own, a worktree of
// the project's repository, so the change travels with the branch being worked on; the project folder when from is empty.
func (c *Ci) checkoutOf(ctx context.Context, project string, from string) (string, error) {
	if from == "" {
		return project, nil
	}
	if err := checkDir(from); err != nil {
		return "", err
	}
	checkout := canonicalRunDir(from)
	common := c.gitCommonDir(ctx, checkout)
	if common == "" || common != c.gitCommonDir(ctx, project) {
		return "", uimsg.Errorf(uimsg.Make("mission.ci.foreignCheckout", "folder", checkout), "%s is not a checkout of this project: run the command from the project or one of its worktrees", checkout)
	}
	return checkout, nil
}

type CiPlacementJob struct {
	Name  string `json:"name"`
	Title string `json:"title,omitempty"`
	// Placement is what the project folder's pipeline file says, empty when the job has no placement of its own.
	Placement     string   `json:"placement,omitempty"`
	NeedsComputer bool     `json:"needscomputer,omitempty"`
	RemoteJobs    []string `json:"remotejobs,omitempty"`
	// Effective is where the job goes when nothing about a run keeps it here: local, remote or loaded. Source is where that
	// comes from (the CiSource constants), and Note says it in a sentence.
	Effective string      `json:"effective"`
	Source    string      `json:"source"`
	Note      string      `json:"note"`
	NoteText  *uimsg.Text `json:"notetext,omitempty"`
	// InCheckout is set when the caller's checkout, a worktree of the project, says something else of this job than the
	// project folder: runs read the project folder's file, so that is not where the job goes yet.
	InCheckout *CiPlacementCheckout `json:"incheckout,omitempty"`
}

// CiPlacementCheckout is what the caller's checkout says of a job that the project folder's file says differently.
type CiPlacementCheckout struct {
	Placement     string      `json:"placement,omitempty"`
	NeedsComputer bool        `json:"needscomputer,omitempty"`
	Note          string      `json:"note"`
	NoteText      *uimsg.Text `json:"notetext,omitempty"`
}

type CiPlacements struct {
	Dir string `json:"dir"`
	// Checkout is the caller's checkout when it is a worktree of the project and not the project folder itself: the jobs
	// say where a run goes, which reads the project folder's file, and InCheckout where this checkout's file differs.
	Checkout string `json:"checkout,omitempty"`
	// Default: what decides a job that says nothing itself: CiDefaultBySaaSFoundry when ci.overflow does,
	// CiDefaultByVisibility when the repository's visibility does.
	Default string `json:"default"`
	// Visibility is the repository's, read only when a default needs it, empty when it was not or could not be.
	Visibility string `json:"visibility,omitempty"`
	// Overflow: ci.overflow of the working branch on origin lets jobs go remote (SaaSFoundryAI projects).
	Overflow bool             `json:"overflow,omitempty"`
	Jobs     []CiPlacementJob `json:"jobs"`
}

const (
	CiDefaultBySaaSFoundry = "saasfoundry"
	CiDefaultByVisibility  = "visibility"
)

// Placements lists the jobs of the project's pipeline with where each one goes, as the next run would place it. A run reads
// the pipeline file of the project folder (startAt), so that is the file listed, wherever the caller works: a worktree
// whose file says something else of a job is told apart in InCheckout, and is no run's placement until it has reached the
// project folder.
func (c *Ci) Placements(req CiPlacementsRequest) (CiPlacements, error) {
	if err := checkDir(req.Dir); err != nil {
		return CiPlacements{}, err
	}
	project := canonicalRunDir(req.Dir)
	ctx, cancel := context.WithTimeout(context.Background(), ciGitQueryTimeout)
	defer cancel()
	checkout, err := c.checkoutOf(ctx, project, req.From)
	if err != nil {
		return CiPlacements{}, err
	}
	pipeline, err := readCiPipeline(project)
	if err != nil {
		return CiPlacements{}, err
	}
	var elsewhere *molten.Pipeline
	rtn := CiPlacements{Dir: req.Dir, Default: CiDefaultByVisibility, Jobs: []CiPlacementJob{}}
	if checkout != project {
		rtn.Checkout = checkout
		// A checkout whose file cannot be read is left out: the project folder's is what runs read.
		if other, err := readCiPipeline(checkout); err == nil {
			elsewhere = other
		}
	}
	overflow := projectOverflow(project, pipeline, c.gitQuery(project))
	defaults := &ciDefaults{c: c, req: ciPlaceAsk{project: project, overflow: overflow}}
	rtn.Overflow = overflow.to != "" && overflow.sf
	if overflow.sf || molten.UsesSaaSFoundry(project) {
		rtn.Default = CiDefaultBySaaSFoundry
	}
	for _, job := range pipeline.Ci.Jobs {
		where := c.whereOf(ctx, defaults.req, job, defaults)
		entry := CiPlacementJob{Name: job.Name, Title: job.Title, Placement: job.Placement, NeedsComputer: job.NeedsComputer, RemoteJobs: job.RemoteJobs,
			Effective: where.mode, Source: where.source, Note: where.note, NoteText: where.noteText}
		if elsewhere != nil {
			entry.InCheckout = checkoutSays(job, elsewhere, project)
		}
		rtn.Jobs = append(rtn.Jobs, entry)
	}
	if defaults.read && defaults.reason == nil {
		rtn.Visibility = defaults.visibility
	}
	return rtn, nil
}

// checkoutSays is what the caller's checkout says of a job that the project folder's file says differently, nil when it
// says the same or does not have the job.
func checkoutSays(job molten.PipelineJob, checkout *molten.Pipeline, project string) *CiPlacementCheckout {
	index := slices.IndexFunc(checkout.Ci.Jobs, func(other molten.PipelineJob) bool { return other.Name == job.Name })
	if index < 0 {
		return nil
	}
	theirs := checkout.Ci.Jobs[index]
	if theirs.Placement == job.Placement && theirs.NeedsComputer == job.NeedsComputer {
		return nil
	}
	var what *uimsg.Text
	var english string
	switch {
	case theirs.NeedsComputer:
		what, english = uimsg.Make("mission.ci.placement.inCheckoutPinned"), "the job needs this computer"
	case theirs.Placement != "":
		what, english = uimsg.Make("mission.ci.placement.inCheckoutPlaced", "placement", theirs.Placement), "the job is placed "+theirs.Placement
	default:
		what, english = uimsg.Make("mission.ci.placement.inCheckoutDefault"), "the job takes the project's default"
	}
	return &CiPlacementCheckout{Placement: theirs.Placement, NeedsComputer: theirs.NeedsComputer,
		Note:     fmt.Sprintf("in this checkout %s: runs apply it once it is in %s", english, project),
		NoteText: uimsg.Make("mission.ci.placement.inCheckout", "folder", project).With("what", what)}
}

type CiPlacementRequest struct {
	Dir string `json:"dir"`
	// From is the caller's checkout, whose pipeline file is edited (CiPlacementsRequest.From).
	From string `json:"from,omitempty"`
	Job  string `json:"job"`
	// Placement is local, remote or loaded; empty takes the job's own placement away, so the project's default applies.
	Placement string `json:"placement,omitempty"`
}

type CiPlacementResult struct {
	Dir       string `json:"dir"`
	Job       string `json:"job"`
	Placement string `json:"placement,omitempty"`
	// Changed is false when the file already said it.
	Changed  bool     `json:"changed"`
	File     string   `json:"file"`
	Warnings []string `json:"warnings,omitempty"`
	// Folder is the project folder, whose pipeline file the runs read. InProject: File is that file. When it is not (File is
	// a worktree's), the change applies to runs once it has reached Folder, and not before.
	Folder    string `json:"folder"`
	InProject bool   `json:"inproject"`
	// Untrusted is set when the developer has not trusted the pipeline as the file says it now (DS-MC-005): a change of
	// placement changes the commands, so the run that reads the file asks, and only a window can answer. For a worktree's
	// file, that run is the first one after the file reaches Folder, and what is trusted now counts then.
	Untrusted *UntrustedInfo `json:"untrusted,omitempty"`
}

// SetPlacement sets the placement of one job in the pipeline file of the caller's checkout, changing nothing else in it.
// The file travels with its branch: the change is the developer's to commit, and the command trust asks again as for any
// change of what a job runs as (AC-5). A worktree's file is written, never the project folder's behind the developer's
// back, so its change applies to runs once it has reached the project folder (InProject says which).
func (c *Ci) SetPlacement(req CiPlacementRequest) (CiPlacementResult, error) {
	if err := checkDir(req.Dir); err != nil {
		return CiPlacementResult{}, err
	}
	if req.Placement != "" && !slices.Contains(molten.PipelinePlacements, req.Placement) {
		return CiPlacementResult{}, uimsg.Errorf(uimsg.Make("mission.ci.placement.unknown", "placement", req.Placement, "placements", strings.Join(molten.PipelinePlacements, ", ")),
			"a placement is %s (got %q)", strings.Join(molten.PipelinePlacements, ", "), req.Placement)
	}
	project := canonicalRunDir(req.Dir)
	ctx, cancel := context.WithTimeout(context.Background(), ciGitQueryTimeout)
	defer cancel()
	checkout, err := c.checkoutOf(ctx, project, req.From)
	if err != nil {
		return CiPlacementResult{}, err
	}
	file := filepath.Join(checkout, molten.ProjectPipelineFile)
	data, err := os.ReadFile(file)
	if err != nil {
		return CiPlacementResult{}, uimsg.Errorf(uimsg.Make("mission.ci.placement.noFile", "file", molten.ProjectPipelineFile), "the project has no %s: %v", molten.ProjectPipelineFile, err)
	}
	before := molten.ValidatePipelineBytes(checkout, data)
	pipeline := before.Pipeline
	if pipeline == nil {
		detail := strings.Join(before.Errors, "; ")
		return CiPlacementResult{}, uimsg.Errorf(uimsg.Make("mission.ci.placement.unreadable", "file", molten.ProjectPipelineFile, "detail", detail), "%s cannot be read: %s", molten.ProjectPipelineFile, detail)
	}
	if pipeline.Ci == nil || !slices.ContainsFunc(pipeline.Ci.Jobs, func(job molten.PipelineJob) bool { return job.Name == req.Job }) {
		return CiPlacementResult{}, uimsg.Errorf(uimsg.Make("mission.ci.placement.noJob", "job", req.Job), "the pipeline declares no CI job %q", req.Job)
	}
	rtn := CiPlacementResult{Dir: req.Dir, Job: req.Job, Placement: req.Placement, File: file, Folder: project, InProject: checkout == project}
	edited, err := molten.SetJobPlacement(data, req.Job, req.Placement)
	if err != nil {
		return CiPlacementResult{}, err
	}
	after := molten.ValidatePipelineBytes(checkout, edited)
	if introduced := newProblems(before.Errors, after.Errors); len(introduced) > 0 {
		return CiPlacementResult{}, uimsg.Errorf(uimsg.Make("mission.ci.placement.refused", "job", req.Job, "detail", strings.Join(introduced, "; ")),
			"the placement of %s is refused: %s", req.Job, strings.Join(introduced, "; "))
	}
	// What the file is read as is the decoder's, not the edit's: it is written only when it says, of this job, what was asked.
	if !placementApplied(after, req.Job, req.Placement) {
		word := req.Placement
		if word == "" {
			word = "default"
		}
		return CiPlacementResult{}, uimsg.Errorf(uimsg.Make("mission.ci.placement.notApplied", "job", req.Job, "placement", word, "file", molten.ProjectPipelineFile),
			"nothing was written: %s would not say %s of %s once edited", molten.ProjectPipelineFile, word, req.Job)
	}
	rtn.Warnings = newProblems(before.Warnings, after.Warnings)
	rtn.Changed = string(edited) != string(data)
	if rtn.Changed {
		info, err := os.Stat(file)
		if err != nil {
			return CiPlacementResult{}, err
		}
		if err := fileutil.AtomicWriteFile(file, edited, info.Mode().Perm()); err != nil {
			return CiPlacementResult{}, err
		}
	}
	if after.Pipeline != nil && after.Valid {
		rtn.Untrusted = untrustedCommands(c.trust, filepath.Clean(req.Dir), after.Pipeline, projectOverflow(project, after.Pipeline, c.gitQuery(project)))
	}
	return rtn, nil
}

// placementApplied: the pipeline as the file reads says placement of the job.
func placementApplied(report molten.PipelineReport, job string, placement string) bool {
	if report.Pipeline == nil || report.Pipeline.Ci == nil {
		return false
	}
	index := slices.IndexFunc(report.Pipeline.Ci.Jobs, func(other molten.PipelineJob) bool { return other.Name == job })
	return index >= 0 && report.Pipeline.Ci.Jobs[index].Placement == placement
}

// newProblems are the messages of after that before did not have: a file that had a problem already is not refused for it.
func newProblems(before []string, after []string) []string {
	var rtn []string
	for _, message := range after {
		if !slices.Contains(before, message) {
			rtn = append(rtn, message)
		}
	}
	return rtn
}
