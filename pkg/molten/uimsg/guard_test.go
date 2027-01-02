// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package uimsg_test

import (
	"encoding/json"
	"go/ast"
	"go/parser"
	"go/token"
	"io/fs"
	"os"
	"path/filepath"
	"reflect"
	"regexp"
	"sort"
	"strconv"
	"strings"
	"testing"
)

// The guard of #656 (AC2): a result field wavesrv fills with English for a window carries its code beside it, and
// every code has its sentence in the shipped locales.

const moltenDir = ".."

var localesDir = filepath.Join("..", "..", "..", "frontend", "moltenterm-shell", "i18n", "locales")

// The json names of the fields that hold a sentence.
var textFieldNames = map[string]bool{
	"message": true, "error": true, "detail": true, "reason": true, "warning": true, "warnings": true,
	"note": true, "msg": true, "err": true, "why": true, "errors": true,
}

// Text fields that need no code, by "package.Struct.Field", with why. Agent-facing text, `molten` output and logs stay
// English; a field that already holds a code is a code, not a sentence.
var englishFields = map[string]string{
	"mission.BranchCiBranch.Error":          "gh's raw error reading a branch's runs, data shown as gh said it (#836)",
	"mission.CiCarried.Error":               "gh's raw error posting a carried-over status, data shown as gh said it, `molten ci run` output is English (#2949)",
	"fileconfine.CheckResult.Error":         "the OS's error resolving a path, logged and never shown: an unresolvable path counts as outside (#1624)",
	"contexts.FolderCheckResult.Error":      "the OS's error resolving a folder, logged and never shown: an unresolvable folder counts as outside and asks (#2518)",
	"pipelinesetup.SurveyReleases.Error":    "gh's raw error, the detail under mc.setup.detect.releasesUnread (#1100)",
	"pipelinesetup.BoardItem.Why":           "the setup agent's own one-line reason, shown on its card as it wrote it (#1163)",
	"brainstorm.Op.Why":                     "Brokk's own words on why two ideas are linked, in the developer's language, read as data (#2246)",
	"brainstorm.Link.Why":                   "Brokk's own words on why two ideas are linked, kept in graph.json as he wrote them (#2246)",
	"brainstorm.Op.Reason":                  "Brokk's own words on why the talk is another project, in the developer's language, read as data (#2248)",
	"brainstorm.ForkRequest.Reason":         "Brokk's own words on why the talk is another project, sent back with the developer's Yes (#2248)",
	"termupdate.OutboxItem.Reason":          "a code (InputReason…) the conversation words under conversation.outbox.reason.*, which TestEveryReasonHasItsWayOut checks (#3212)",
	"termupdate.outMessage.Reason":          "the same code, as the draft's file keeps it (#3212)",
	"secfix.Fix.Reason":                     "a code (Reason…) the window words in the security fix's block and notif.secfix.why.* (#2589)",
	"resources.Slots.Reason":                "a code (ReasonMachineBusy), the budget `molten resources --json` gives agents; the companion block words it (#2766)",
	"resources.Agents.Reason":               "a code (ReasonMachineBusy, ReasonAgentLimit), the budget `molten resources --json` gives agents; the companion block words it (#2766)",
	"resources.StartAdvice.Reason":          "a code (ReasonMachineBusy, ReasonAgentLimit) the windows word under agentStart.* when they ask before an agent starts past the budget (#2770)",
	"resources.SlotStatus.Reason":           "a code (ReasonMachineBusy) in the answer wavesrv gives `molten slot run`, which words its waiting line in English for the agent that reads it (#2767)",
	"resources.FreeResult.Reason":           "a code (FreeGone, FreeActive) in the answer to freeing an idle slot, which the Resources block words under companion.resources.idle.gone and .active (#3063)",
	"agentqueue.Row.Why":                    "a code (Why…) `molten agent queue list` words in English for agents; the queue's window words it (#2985)",
	"agentqueue.Snapshot.Reason":            "a code (WhyLoaded, WhyMemory, WhyAgentLimit) `molten agent queue list` words in English; the queue's window words it (#2985)",
	"agentqueue.StartNowAnswer.Reason":      "the same code, in the answer to `molten agent queue start-now`, which a window words when it asks before going past the budget (#2985)",
	"agentqueue.StartNowAnswer.Message":     "`molten agent queue start-now` output, English for the developer's terminal; a window words Status and Reason instead (#2985)",
	"scheduler.Explanation.Why":             "a code (developer, share, finishing, pin, turn, order) `molten queue explain` words in English for agents; the Queue view words it under queue.why.* (#2986)",
	"scheduler.Ranked.Why":                  "the same code, in the order `molten queue propose` gives agents; the Queue view words it under queue.why.* (#2986)",
	"scheduler.Row.Why":                     "the same code on a row of the queue; the Queue view words it under queue.why.* (#2986)",
	"scheduler.Row.Error":                   "the launcher's raw error (git's, gh's or MoltenTerm's English line), the detail under ErrorCode, which the Queue view words (#2986)",
	"scheduler.RoomPlaces.Reason":           "a code (ReasonMachineBusy), the same as resources.Slots.Reason; the Queue view words it under queue.room.no.* (#2986)",
	"scheduler.RoomAgents.Reason":           "a code (WhyLoaded, WhyMemory, WhyAgentLimit: agentqueue's, worked out from resources.Agents.Reason and Cause); the Queue view words it under queue.room.no.* (#2986, #3066)",
	"agentqueue.Launch.Error":               "the launcher's raw error (git's, gh's or MoltenTerm's English line), the detail under Why=failed, which the queue's window words (#2985)",
	"secfix.Unblocked.Detail":               "gh's or MoltenTerm's raw reason a pull request could not be brought back, cleaned to one line: the detail under its outcome code, which the block words (#2590)",
	"brainstorm.LoadResult.Error":           "a code (Reason…) the Brainstorms widget words under boss.brainstorm.failed.* (#2248)",
	"brainstorm.ActionResult.Error":         "a code (Reason…) the Brainstorms widget words under boss.brainstorm.failed.* (#2248)",
	"brainstorm.EditResult.Error":           "a code (Reason…) the layer's Undo bar words under boss.brainstorm.edits.failed.* (#2247)",
	"brainstorm.ProjectResult.Error":        "a code (Refusal…, Reason…) the project card words under boss.brainstorm.project.refused.* (#2250)",
	"brainstorm.SetupResult.Error":          "a code (Refusal…, Reason…) the SaaSFoundryAI card words under boss.brainstorm.launch.refused.* (#2251)",
	"brainstorm.HandoffResult.Error":        "a code (Refusal…, Reason…) the hand-off card words under boss.brainstorm.launch.refused.* (#2251)",
	"pipelinesetup.BoardExplain.Note":       "the setup agent's own words beside the highlighted step (#1163)",
	"pipelinesetup.BoardRefusal.Detail":     "`molten pipeline setup` output, agent-facing (#1163)",
	"mission.SetupAgentRequest.Why":         "the setup agent's own words, sent by `molten pipeline setup` (#1163)",
	"molten.MorphDesignChoice.Detail":       "the design agent's own line under a choice, shown as it wrote it in the design panel (#1888)",
	"molten.MorphDesignDraft.Note":          "the design agent's own sentence about its draft, shown as it wrote it in the design panel (#1888)",
	"mission.SetupAgentRequest.Note":        "the setup agent's own words, sent by `molten pipeline setup` (#1163)",
	"onboarding.agentSignInRequest.Note":    "a line the frontend already translated (signInNote), printed above the sign-in command (#1723)",
	"agentaccounts.SignInRequest.Note":      "a line the frontend already translated, printed above an account's sign-in command (#2687)",
	"review.MergePlan.Warnings":             "check ids (MergeCheck codes), worded by the Validate sheet",
	"review.MergeRecord.Error":              "gh's raw error (tokens masked), the detail under Code, which the sheet words",
	"review.Forecast.Error":                 "a code (ForecastError…) the Reviews list words under reviews.forecast.error.*",
	"review.Forecast.Message":               "git's or gh's raw error (tokens masked), the detail under Error's code",
	"review.MarkReadyResult.Reason":         "a code (MarkReadyReason…) the Reviews list words",
	"review.MarkReadyResult.Message":        "gh's raw error, the detail of the reason error",
	"review.RestartResult.Reason":           "a code (RestartReason…) the Review tab words",
	"brokksession.Result.Reason":            "a code (Reason…) the panel's talk field words (boss.panel.talk.*, #2003)",
	"mcpbrowser.ContextTab.Note":            "agent-facing, as tabs_context words it for the MCP tool and `molten browser list` prints it: \"shared just now\", \"given back\" (#971, #2596)",
	"agentrequest.File.Note":                "the sending agent's own words on a file it hands over, shown as it wrote them in the request's entry (#3166)",
	"brokksession.TalkState.Reason":         "the same code, as the talk every window shows keeps it (boss.panel.talk.*, #2382)",
	"mission.AnnotateResult.Reason":         "a code (AnnotateRefused…) the annotate review words under browser.annotate.refused.* (#2327)",
	"brokksession.Result.Message":           "the English detail of a refusal, logged and never shown: the field words the Reason (#2003)",
	"review.BatchItem.Reason":               "a code (BatchReason…) the Reviews list and the notifications word",
	"review.BatchItem.Note":                 "the agent's own words on an ambiguous conflict, data",
	"review.BatchItem.Detail":               "gh's or git's raw error (tokens masked), the detail under Reason's code",
	"review.DiscussRequest.Message":         "the developer's own message, typed for the agent",
	"review.PublishNote.Note":               "a code (Note…) the Publish sheet words",
	"review.LeftoverAsk.Why":                "a code (LeftoverWhy…) the leftover's card words (#1143)",
	"review.LeftoverAsk.Reason":             "the owner agent's own outcome line, shown as it wrote it (#1143)",
	"reviewsession.sourceInfo.Why":          "review_context output, agent-facing",
	"reviewsession.ciInfo.Why":              "review_context output, agent-facing",
	"reviewsession.untrustedText.Note":      "MCP tool output, agent-facing",
	"browseragent.tabEntry.Note":            "tabs_context output, agent-facing (#971)",
	"browseragent.WebReadAnswer.Error":      "the refusal `wsh web get` prints to the agent, agent-facing (#1976)",
	"reviewsession.reviewContext.Note":      "review_context output, agent-facing",
	"reviewsession.translateInfo.Note":      "MCP tool output, agent-facing",
	"mcpreview.BriefResult.Reason":          "a code (#652) the Review tab words (review-session-text.ts)",
	"mcpreview.BriefResult.Message":         "the English detail of Reason's code (#652)",
	"mcpreview.SessionInfo.Reason":          "a code (#652) the Review tab words (review-session-text.ts)",
	"mcpreview.SessionInfo.Message":         "the English detail of Reason's code (#652)",
	"mcpreview.StartResult.Reason":          "a code (#652) the Review tab words (review-session-text.ts)",
	"mcpreview.StartResult.Message":         "the English detail of Reason's code (#652)",
	"mcpreview.AskResult.Reason":            "a code (#652) the Review tab words (review-session-text.ts)",
	"mcpreview.AskResult.Message":           "the English detail of Reason's code (#652)",
	"mcpreview.DiscussRequest.Message":      "the developer's own message, typed for the agent",
	"termupdate.AgentInputResult.Reason":    "a code (InputReason...), not a sentence",
	"termupdate.OutdatedTerminal.Reason":    "a code (Reason...), the header words it under termupdate.*",
	"termupdate.PromptAnswer.Reason":        "a code (PromptReason..., InputReason...), not a sentence",
	"molten.DurableSession.Reason":          "a code (SessionReason...), the Sessions view words it under sessions.reason.*",
	"agentcontinuity.FeatureSupport.Reason": "a code (Reason...), the agent features model words it (#1683)",
	"agentcontinuity.FeatureSupport.Note":   "the compatibility matrix's technical note, `molten agent list --features` output, agent-facing (#1683)",
	"molten.AgentSettled.Note":              "the settler's own one-line why, shown on the card as written (#1876)",
	"molten.AgentStopSettleRequest.Note":    "the developer's or the lead's own one-line why, kept as written (#1876)",
	"handoffwire.SettleRequest.Note":        "`molten agent decision settle --note`, the lead's own words (#1876)",
	"handoffwire.SettleResult.Note":         "the note as kept, `molten agent decision settle` output, agent-facing (#1876)",
	"handoffwire.SendResult.Message":        "agent-facing: the sending agent reads it (MCP send_to_agent)",
	"handoffwire.FileRef.Note":              "agent-written brief content, typed for the receiving agent",
	"handoffwire.LinkRef.Note":              "agent-written brief content, typed for the receiving agent",
	"handoffwire.PendingFile.Note":          "the sender's own words, read as written in the card's brief (#1891)",
	"handoffwire.PendingLink.Note":          "the sender's own words, read as written in the card's brief (#1891)",
	"mission.BranchPlan.Reason":             "a code (merged-pr, open-pr...) the window words under mc.branches.reason/keep",
	"mission.GithubSnapshot.Message":        "gh's own error output, shown inside mc.github.state.error",
	"mission.ReviewsAnswer.Message":         "gh's own error output (the collector's GithubSnapshot.Message)",
	"mission.MergedHistoryAnswer.Error":     "gh's error reading the merged history (#960), only a tooltip under reviews.history.error",
	"molten.PipelineReport.Errors":          "the project file validator's diagnostics, shared with `molten project validate` and the agents that fix the file",
	"molten.PipelineReport.Warnings":        "the project file validator's diagnostics, shared with `molten project validate`",
	"mission.CicdPlan.Errors":               "the project file validator's diagnostics, shared with `molten project validate` (#2695)",
	"mission.CiPlacementResult.Warnings":    "the project file validator's warnings on the pipeline after the change, as `molten project validate` says them (#2981)",
	"pipelinesetup.Source.Detail":           "data under Code (a branch, a version, an environment, a provider's own words), worded by mc.setup.source.* (#1030)",
	"pipelinesetup.Protection.Error":        "gh's own words on why the release branch's protection could not be read, shown under mc.setup.protection.unread (#1046)",
	"pipelinesetup.ProviderDraft.Warnings":  "a draft provider's own diagnostics (sf pipeline draft), shown as it said them (#1030)",
	"pipelinesetup.sfDraftAnswer.Warnings":  "sf pipeline draft's own output, read as data (#1030)",
	"pipelinesetup.DraftAnswer.Warnings":    "a draft provider's own diagnostics, shown as it said them (#1030)",
	"pipelinesetup.TechDocPlan.Warnings":    "a doc backend's or the validator's own words, shown under mc.setup.techdoc.fallback (#1107)",
	"pipelinesetup.DraftAnswer.Errors":      "the project file validator's diagnostics on the proposal, as molten project validate says them (#1030)",
	"pipelinesetup.RefineAnswer.Errors":     "the project file validator's diagnostics on the agent's proposal (#1030)",
	"pipelinesetup.CheckAnswer.Errors":      "the project file validator's diagnostics on the update, as molten project validate says them (#1086)",
	"pipelinesetup.ApplyAnswer.Errors":      "the project file validator's diagnostics on the ticked changes (#1099)",
	"pipelinesetup.StepChange.Why":          "the agent's own words on why it proposes a change, shown as it said them (#1099)",
	"pipelinesetup.agentChange.Why":         "the agent's answer, read as data (#1099)",
	"pipelinesetup.RejectedChange.Detail":   "data under Code (a field, a step, the validator's diagnostics), worded by mc.setup.proposal.rejected.* (#1099)",
	"pipelinesetup.UpdateReason.Detail":     "data under Code (a branch name, a count), worded by mc.setup.update.reason.* (#1086)",
	"versions.BumpDecision.Reason":          "`molten release plan` output; the window computes its own plan (releases/versions.ts)",
	"versions.PlanResult.Reason":            "`molten release plan` output; the window computes its own plan (releases/versions.ts)",
	"agentcontinuity.Capability.Note":       "agent capability table read by `molten` and agents, not shown in a window",
	"agentcontinuity.BriefingChannel.Note":  "agent capability table read by `molten` and agents, not shown in a window",
	"agentcontinuity.Detection.Reason":      "install detection read by `molten` and logs, not shown in a window",
	"agenthook.AgentStateRequest.Message":   "the agent's own words, sent by `molten agent state`: data, not a sentence of ours",
	"agenthook.HookInput.Message":           "Claude Code's notification text read from its hook input: the agent's words, not ours",
	"agenthook.HookInput.ErrorKind":         "the error type Claude Code's StopFailure hook names in its input, a code of the agent read to tell a refused sign-in and never kept or shown (FR-BOSS-018)",
	"agenthook.rpcMessage.Error":            "the RPC wire's error string, read by `molten`, never shown in a window",
	"molten.AgentHookOffer.Reason":          "already a code (HookOffer…), worded by the window",
	"molten.AgentStateRequest.Message":      "the agent's own words, sent by `molten agent state`: data, not a sentence of ours",
	"molten.AgentStateInfo.Message":         "the agent's own words, relayed as they are: data, not a sentence of ours",
	"browseragent.setFieldResult.Error":     "page script result read by the browser tools, the agent sees it",
	"browseragent.insertTextResult.Error":   "page script result code read by the browser tools, never shown (#2956)",
	"browseragent.navigateResult.Error":     "navigation result read by the browser tools, the agent sees it",
	"companion.ExperimentalInfo.Reason":     "already a code (UsageReason), worded by companion-gauges-model.ts",
	"companion.UsageInfo.Reason":            "already a code (UsageReason), worded by companion-gauges-model.ts",
	"keepawake.PermissionAnswer.Reason":     "the answer the agent's PermissionRequest hook reads (agent-facing); the window shows Approval.ReasonText",
	"keepawake.PermissionAnswer.Message":    "why a deny, for the agent's PermissionRequest hook (agent-facing, #2257); never shown in a window",
	"keepawake.Approval.Detail":             "the request's command or path (data, not a sentence)",
	"mcpbrowser.rpcError.Message":           "MCP error the agent reads (agent-facing)",
	"agentparts.PartState.Reason":           "read only by `molten mod` output (cmd/wsh), which stays English",
	"release.CarryOutcome.Error":            "git's or gh's own words on why a carry failed: logged by the line watch and printed by `molten release carry`, in no window, whose notifications carry codes (#2912)",
	"release.TicketBase.Reason":             "`molten release line --ticket` output for the agent that builds the ticket; no window reads it, a panel words a ticket's base from From, Line, Milestone and Version (#2912)",
	"prexplain.Explanation.Reason":          "a code (Reason…) the Validate window words when a pull request's explanation is missing: no agent, no network, a failed run (FR-REV-039, #3129)",
	"prexplain.Entry.Reason":                "the same code, kept in the store file beside a failed run; never shown as it is (FR-REV-039, #3129)",
}

type textField struct {
	key      string
	pos      string
	hasCoded bool
}

func jsonName(tag *ast.BasicLit) string {
	if tag == nil {
		return ""
	}
	raw, err := strconv.Unquote(tag.Value)
	if err != nil {
		return ""
	}
	name, _, _ := strings.Cut(reflect.StructTag(raw).Get("json"), ",")
	return name
}

func isTextType(expr ast.Expr) bool {
	switch e := expr.(type) {
	case *ast.Ident:
		return e.Name == "string"
	case *ast.ArrayType:
		id, ok := e.Elt.(*ast.Ident)
		return ok && id.Name == "string"
	}
	return false
}

func isCodedType(expr ast.Expr) bool {
	switch e := expr.(type) {
	case *ast.StarExpr:
		return isCodedType(e.X)
	case *ast.ArrayType:
		return isCodedType(e.Elt)
	case *ast.SelectorExpr:
		pkg, ok := e.X.(*ast.Ident)
		return ok && pkg.Name == "uimsg" && e.Sel.Name == "Text"
	case *ast.Ident:
		return e.Name == "Text"
	}
	return false
}

func goSources(t *testing.T) []string {
	t.Helper()
	var files []string
	err := filepath.WalkDir(moltenDir, func(path string, d fs.DirEntry, err error) error {
		if err != nil {
			return err
		}
		if d.IsDir() || !strings.HasSuffix(path, ".go") || strings.HasSuffix(path, "_test.go") {
			return nil
		}
		files = append(files, path)
		return nil
	})
	if err != nil {
		t.Fatal(err)
	}
	return files
}

func textFields(t *testing.T) []textField {
	t.Helper()
	var out []textField
	fset := token.NewFileSet()
	for _, path := range goSources(t) {
		file, err := parser.ParseFile(fset, path, nil, parser.SkipObjectResolution)
		if err != nil {
			t.Fatal(err)
		}
		ast.Inspect(file, func(n ast.Node) bool {
			spec, ok := n.(*ast.TypeSpec)
			if !ok {
				return true
			}
			st, ok := spec.Type.(*ast.StructType)
			if !ok {
				return true
			}
			coded := map[string]bool{}
			for _, f := range st.Fields.List {
				if isCodedType(f.Type) {
					for _, name := range f.Names {
						coded[name.Name] = true
					}
				}
			}
			for _, f := range st.Fields.List {
				if !isTextType(f.Type) || !textFieldNames[jsonName(f.Tag)] {
					continue
				}
				for _, name := range f.Names {
					out = append(out, textField{
						key:      file.Name.Name + "." + spec.Name.Name + "." + name.Name,
						pos:      fset.Position(f.Pos()).String(),
						hasCoded: coded[name.Name+"Text"],
					})
				}
			}
			return true
		})
	}
	return out
}

func TestTextFieldsCarryACode(t *testing.T) {
	fields := textFields(t)
	if len(fields) < 20 {
		t.Fatalf("found only %d text fields: the scan is broken", len(fields))
	}
	seen := map[string]bool{}
	var missing []string
	for _, f := range fields {
		seen[f.key] = true
		if f.hasCoded {
			continue
		}
		if _, ok := englishFields[f.key]; ok {
			continue
		}
		missing = append(missing, f.pos+": "+f.key)
	}
	sort.Strings(missing)
	if len(missing) > 0 {
		t.Errorf("text fields without a sibling <Field>Text *uimsg.Text (add one and fill it, or list the field in englishFields with why):\n%s", strings.Join(missing, "\n"))
	}
	var stale []string
	for key := range englishFields {
		if !seen[key] {
			stale = append(stale, key)
		}
	}
	sort.Strings(stale)
	if len(stale) > 0 {
		t.Errorf("englishFields entries that match no text field: %v", stale)
	}
}

var makeCall = regexp.MustCompile(`uimsg\.Make\(\s*([^,)]*)`)

func loadLocale(t *testing.T, code string) map[string]any {
	t.Helper()
	raw, err := os.ReadFile(filepath.Join(localesDir, code+".json"))
	if err != nil {
		t.Fatal(err)
	}
	var dict map[string]any
	if err := json.Unmarshal(raw, &dict); err != nil {
		t.Fatal(err)
	}
	return dict
}

func lookup(dict map[string]any, key string) (string, bool) {
	var cur any = dict
	for _, part := range strings.Split(key, ".") {
		m, ok := cur.(map[string]any)
		if !ok {
			return "", false
		}
		cur, ok = m[part]
		if !ok {
			return "", false
		}
	}
	s, ok := cur.(string)
	return s, ok
}

func TestCodesHaveTheirSentences(t *testing.T) {
	locales := map[string]map[string]any{"en": loadLocale(t, "en"), "fr": loadLocale(t, "fr")}
	codes := 0
	var problems []string
	for _, path := range goSources(t) {
		if filepath.Base(filepath.Dir(path)) == "uimsg" {
			continue
		}
		raw, err := os.ReadFile(path)
		if err != nil {
			t.Fatal(err)
		}
		for _, m := range makeCall.FindAllStringSubmatch(string(raw), -1) {
			code, err := strconv.Unquote(strings.TrimSpace(m[1]))
			if err != nil {
				problems = append(problems, path+": uimsg.Make's code must be a string literal, got "+m[1])
				continue
			}
			codes++
			for lang, dict := range locales {
				if _, ok := lookup(dict, "server."+code); !ok {
					problems = append(problems, path+": "+lang+".json has no key server."+code)
				}
			}
		}
	}
	sort.Strings(problems)
	if len(problems) > 0 {
		t.Errorf("%s", strings.Join(problems, "\n"))
	}
	t.Logf("%d coded sentences", codes)
}
