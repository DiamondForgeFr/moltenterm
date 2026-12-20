// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package browseragent

import (
	"context"
	"errors"
	"fmt"
	"slices"
	"strings"
	"time"

	"github.com/wavetermdev/waveterm/pkg/molten/agentlinks"
	"github.com/wavetermdev/waveterm/pkg/molten/agentlinkwire"
	"github.com/wavetermdev/waveterm/pkg/molten/localroute"
	"github.com/wavetermdev/waveterm/pkg/molten/mcpbrowser"
	"github.com/wavetermdev/waveterm/pkg/panichandler"
)

// `molten browser` (#2596, FR-BRW-008): the same tools for an agent that has no MCP server. A command is one call of
// one tool, so it runs here, through Call, like an MCP call: the scope, the site permissions, the reuse questions, the
// control bar and the log are the tools' own. What a command line lacks is a connection that lasts, which a session
// hangs on, so the terminal's session is the one its MCP server opened when it has one (the tab ids are then the
// server's), else one the first command opens and the next ones find, whose tabs stay its own until its terminal goes.

const (
	cliSourcePrefix = "cli:"

	// How often the sessions of terminals that closed are forgotten.
	cliSweepEvery = time.Minute

	// mcpbrowser.ErrSessionEnded points a caller of the MCP server at the command line: a command that meets it runs
	// again on a session of its own, and says this only when the second try ends too.
	errCliSessionEnded = "This terminal's browser session ended while the command ran: run it again"
)

// cliGate is the developer's Stop of a terminal's browser server (FR-CONT-022), which tests replace.
var cliGate = agentlinks.GateBlock

func cliSource(blockId string) string {
	return cliSourcePrefix + blockId
}

func isCliSource(source string) bool {
	return strings.HasPrefix(source, cliSourcePrefix)
}

// CliCall runs one tool for the terminal the caller's token names. The caller must be that terminal's own wsh, and the
// token is checked as Hello checks it: nothing else names the terminal.
func (m *Manager) CliCall(ctx context.Context, caller localroute.Caller, req mcpbrowser.CliRequest) mcpbrowser.CallResult {
	blockId, err := m.cliPane(ctx, caller, req.Token)
	if err != nil {
		return mcpbrowser.ErrorResult(err.Error())
	}
	if !mcpbrowser.CliTool(req.Tool) {
		return mcpbrowser.ErrorResult(mcpbrowser.ErrUnknownTool)
	}
	// The developer's Stop of this terminal's browser server holds for the command line too, and ends the tabs it holds.
	if err := cliGate(blockId, agentlinkwire.ServerBrowser); err != nil {
		m.endSessions(func(s *session) bool { return s.source == cliSource(blockId) }, "stopped by the developer")
		return mcpbrowser.ErrorResult(err.Error())
	}
	m.sweepPictures(blockId)
	// A session that went with its route between the lookup and the call is not the command's fault: look again once.
	for attempt := 0; attempt < 2; attempt++ {
		info, source := m.paneSession(blockId)
		result := m.Call(ctx, source, mcpbrowser.CallRequest{SessionId: info.id, Tool: req.Tool, Args: req.Args})
		if !(result.IsError && len(result.Content) > 0 && result.Content[0].Text == mcpbrowser.ErrSessionEnded) {
			return m.keepPictures(info.id, blockId, req.ForgetAfterRead, result)
		}
	}
	return mcpbrowser.ErrorResult(errCliSessionEnded)
}

// UseCaptureDir names the folder MoltenTerm keeps the command line's pictures in, and empties it: what an earlier run
// left there is deleted at start.
func (m *Manager) UseCaptureDir(root string) error {
	m.captureRoot = root
	return m.makeCaptures()
}

// makeCaptures empties the pictures' folder and makes it ready. It is also what a sweep runs again when that failed at
// start (a folder that could not be emptied, a disk that was full): without it every command that brings a picture back
// would refuse until MoltenTerm restarts.
func (m *Manager) makeCaptures() error {
	store := makeCaptureStore(m.captureRoot, func() time.Time { return m.now() })
	if err := store.clear(); err != nil {
		return err
	}
	m.captures.Store(store)
	return nil
}

// sweepPictures deletes, at the start of a command, the pictures that are due: the ones this terminal's agent asked to
// forget once read that are old enough to have been read (captureReadAge), and the ones older than their lifetime.
func (m *Manager) sweepPictures(blockId string) {
	store := m.captures.Load()
	if store == nil {
		return
	}
	store.forgetRead(blockId)
	store.sweep()
}

// keepPictures writes the pictures a result holds to files, in the folder of the session that took them, and tells the
// agent where they are instead of sending them: a picture is never printed to the terminal, and a file the agent has
// read is a file MoltenTerm deletes.
func (m *Manager) keepPictures(sessionId string, blockId string, forgetAfterRead bool, result mcpbrowser.CallResult) mcpbrowser.CallResult {
	if !slices.ContainsFunc(result.Content, func(c mcpbrowser.ContentItem) bool { return c.Type == mcpbrowser.ContentImage }) {
		return result
	}
	if result.IsError {
		return dropPictures(result)
	}
	store := m.captures.Load()
	if store == nil {
		return mcpbrowser.ErrorResult(mcpbrowser.ErrPictureNotSaved)
	}
	kept := mcpbrowser.CallResult{IsError: result.IsError, Data: result.Data}
	for _, item := range result.Content {
		if item.Type != mcpbrowser.ContentImage {
			kept.Content = append(kept.Content, item)
			continue
		}
		file, err := store.write(sessionId, blockId, item, forgetAfterRead)
		if err != nil {
			for _, written := range kept.Files {
				store.forget(blockId, []string{written.Path}, false)
			}
			return mcpbrowser.ErrorResult(err.Error())
		}
		kept.Files = append(kept.Files, file)
		kept.Content = append(kept.Content, mcpbrowser.ContentItem{Type: mcpbrowser.ContentText, Text: pictureLine(file, forgetAfterRead)})
	}
	return kept
}

// dropPictures is a failed batch's answer without the pictures its earlier steps took: a refusal prints its sentences
// only, and a picture nobody reads is not kept.
func dropPictures(result mcpbrowser.CallResult) mcpbrowser.CallResult {
	kept := mcpbrowser.CallResult{IsError: true}
	for _, item := range result.Content {
		if item.Type == mcpbrowser.ContentImage {
			item = mcpbrowser.ContentItem{Type: mcpbrowser.ContentText, Text: "(A picture taken before the error is not kept.)"}
		}
		kept.Content = append(kept.Content, item)
	}
	return kept
}

// pictureLine is what the agent reads of a picture: where it is, and what becomes of it.
func pictureLine(file mcpbrowser.CliFile, forgetAfterRead bool) string {
	kind := "PNG"
	if file.Mimetype == mimeJpeg {
		kind = "JPEG"
	}
	if forgetAfterRead {
		return fmt.Sprintf("Picture file: %s (%s, %d bytes). Read it now: MoltenTerm deletes it at a molten browser command you run once it is %d minute old, and after %d minutes at the latest.",
			file.Path, kind, file.Bytes, int(captureReadAge/time.Minute), int(captureTtl/time.Minute))
	}
	return fmt.Sprintf("Picture file: %s (%s, %d bytes). Read it, then run molten browser forget with its path: MoltenTerm deletes it after %d minutes at the latest.",
		file.Path, kind, file.Bytes, int(captureTtl/time.Minute))
}

// CliForget deletes pictures of the terminal the caller's token names: `molten browser forget`. It stays open when the
// developer stopped the terminal's browser server: deleting what was taken is never what Stop is there to prevent.
func (m *Manager) CliForget(ctx context.Context, caller localroute.Caller, req mcpbrowser.CliForgetRequest) (mcpbrowser.CliForgetResult, error) {
	blockId, err := m.cliPane(ctx, caller, req.Token)
	if err != nil {
		return mcpbrowser.CliForgetResult{}, err
	}
	if len(req.Files) == 0 && !req.All {
		return mcpbrowser.CliForgetResult{}, errors.New(mcpbrowser.ErrForgetWhatNeeded)
	}
	store := m.captures.Load()
	if store == nil {
		return mcpbrowser.CliForgetResult{}, nil
	}
	store.forgetRead(blockId)
	return store.forget(blockId, req.Files, req.All)
}

// sweepPicturesEvery deletes the pictures that outlived their lifetime, whether or not a command runs.
func sweepPicturesEvery(manager *Manager, every time.Duration) {
	ticker := time.NewTicker(every)
	defer ticker.Stop()
	for range ticker.C {
		sweepPicturesOnce(manager)
	}
}

// A sweep that panics must not end the sweeping: the next one goes on. When the folder of pictures could not be made at
// start, the sweep makes it again.
func sweepPicturesOnce(manager *Manager) {
	defer func() {
		panichandler.PanicHandler("molten:browseragent:picturesweep", recover())
	}()
	if store := manager.captures.Load(); store != nil {
		store.sweep()
		return
	}
	if manager.captureRoot == "" {
		return
	}
	if err := manager.makeCaptures(); err == nil {
		manager.logf("%s the folder of the command line's pictures is ready now\n", logPrefix)
	}
}

func (m *Manager) cliPane(ctx context.Context, caller localroute.Caller, token string) (string, error) {
	if token == "" || !caller.IsLocalTerminal {
		return "", errors.New(mcpbrowser.ErrNotInMoltenTerm)
	}
	blockId, err := m.env.VerifyToken(token)
	if err != nil || blockId == "" {
		return "", errors.New(mcpbrowser.ErrNotInMoltenTerm)
	}
	if caller.BlockId != "" && caller.BlockId != blockId {
		return "", errors.New(mcpbrowser.ErrNotInMoltenTerm)
	}
	if err := m.checkPane(ctx, blockId); err != nil {
		return "", err
	}
	return blockId, nil
}

// paneSession is the session the terminal's commands run in, and the route it answers to: the newest one the terminal
// has that is not parked, whoever opened it, else a new one of the command line's.
func (m *Manager) paneSession(blockId string) (sessionInfo, string) {
	if info, source, ok := m.newestSessionOf(blockId); ok {
		return info, source
	}
	name := agentDisplayName(m.env.AgentName(blockId), "")
	source := cliSource(blockId)
	info, opened := m.openSessionLocked(source, blockId, name)
	if opened {
		m.logf("%s session=%s agent=%q started by molten browser\n", logPrefix, shortId(info.id), info.agentName)
	}
	return info, source
}

func (m *Manager) newestSessionOf(blockId string) (sessionInfo, string, bool) {
	m.lock.Lock()
	defer m.lock.Unlock()
	var newest *session
	for _, s := range m.sessions {
		if s.blockId != blockId || s.parked {
			continue
		}
		if newest == nil || s.started.After(newest.started) {
			newest = s
		}
	}
	if newest == nil {
		return sessionInfo{}, "", false
	}
	return sessionInfo{id: newest.id, blockId: newest.blockId, agentName: newest.agentName}, newest.source, true
}

// adoptCliSessionLocked gives the session a terminal's commands opened to the MCP server that connects for the same
// terminal: the agent keeps the tabs it opened from the command line, and the terminal keeps one session, which is
// the one the panel's Share with agent offers.
func (m *Manager) adoptCliSessionLocked(source string, blockId string, name string) (sessionInfo, bool) {
	if isCliSource(source) {
		return sessionInfo{}, false
	}
	s := m.sessionOnLocked(cliSource(blockId), blockId)
	if s == nil {
		return sessionInfo{}, false
	}
	s.source = source
	s.agentName = name
	return sessionInfo{id: s.id, blockId: s.blockId, agentName: s.agentName}, true
}

// sweepCliSessions ends the command line's sessions whose terminal is gone: no route going down tells it, as it does
// for an MCP server's session. Their tabs stay open as the developer's.
func (m *Manager) sweepCliSessions(ctx context.Context) {
	for _, s := range m.cliSessions() {
		if _, ok := m.paneOf(ctx, s.blockId); ok {
			continue
		}
		m.endSessions(func(x *session) bool { return x.id == s.id && isCliSource(x.source) }, "terminal closed")
	}
}

func (m *Manager) cliSessions() []sessionInfo {
	m.lock.Lock()
	defer m.lock.Unlock()
	var rtn []sessionInfo
	for _, s := range m.sessions {
		if isCliSource(s.source) {
			rtn = append(rtn, sessionInfo{id: s.id, blockId: s.blockId, agentName: s.agentName})
		}
	}
	return rtn
}
