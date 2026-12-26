// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package wcore

import (
	"context"
	"fmt"
	"slices"

	"github.com/wavetermdev/waveterm/pkg/molten"
	"github.com/wavetermdev/waveterm/pkg/waveobj"
	"github.com/wavetermdev/waveterm/pkg/wps"
	"github.com/wavetermdev/waveterm/pkg/wstore"
)

// CreateAgentTab makes a tab for an agent MoltenTerm starts on the developer's request (#758), never activated: hidden
// (out of sight, pkg/molten/hiddentabs.go) or shown in the tab bar for the window to activate. The tab and its place in
// the hidden list reach the windows in one update, so a hidden tab never flashes in the tab bar.
func CreateAgentTab(ctx context.Context, workspaceId string, name string, meta waveobj.MetaMapType, hidden bool) (string, error) {
	if workspaceId == "" {
		return "", fmt.Errorf("workspaceid is required")
	}
	ctx = waveobj.ContextWithUpdates(ctx)
	tab, err := createTabObj(ctx, workspaceId, name, meta)
	if err != nil {
		return "", err
	}
	if hidden {
		ws, err := GetWorkspace(ctx, workspaceId)
		if err != nil {
			return "", err
		}
		molten.SetHiddenTabIds(ws, append(molten.HiddenTabIds(ws), tab.OID))
		wstore.DBUpdate(ctx, ws)
	}
	wps.Broker.SendUpdateEvents(waveobj.ContextGetUpdatesRtn(ctx))
	SendWaveObjUpdate(waveobj.MakeORef(waveobj.OType_Workspace, workspaceId))
	SendWaveObjUpdate(waveobj.MakeORef(waveobj.OType_Tab, tab.OID))
	return tab.OID, nil
}

// CloseAgentTab takes away an agent's tab whose terminal could not be made.
func CloseAgentTab(ctx context.Context, tabId string) error {
	workspaceId, err := wstore.DBFindWorkspaceForTabId(ctx, tabId)
	if err != nil || workspaceId == "" {
		return fmt.Errorf("the tab %s is in no workspace: %v", tabId, err)
	}
	return closeTabOf(ctx, workspaceId, tabId)
}

func closeTabOf(ctx context.Context, workspaceId string, tabId string) error {
	ctx = waveobj.ContextWithUpdates(ctx)
	ws, err := GetWorkspace(ctx, workspaceId)
	if err != nil {
		return err
	}
	wasActive := ws.ActiveTabId == tabId
	newActiveTabId, err := DeleteTab(ctx, workspaceId, tabId, false)
	if err != nil {
		return err
	}
	wps.Broker.SendUpdateEvents(waveobj.ContextGetUpdatesRtn(ctx))
	SendWaveObjUpdate(waveobj.MakeORef(waveobj.OType_Workspace, workspaceId))
	if wasActive && newActiveTabId != "" {
		SendActiveTabUpdate(ctx, workspaceId, newActiveTabId)
	}
	return nil
}

// CloseAgentTerminal closes the terminal of an agent that finished cleanly (#758), and its tab when nothing else is
// there (the developer did not keep working in it).
func CloseAgentTerminal(ctx context.Context, blockId string) error {
	tabId, err := wstore.DBFindTabForBlockId(ctx, blockId)
	if err != nil || tabId == "" {
		return DeleteBlock(ctx, blockId, false)
	}
	tab, _ := wstore.DBGet[*waveobj.Tab](ctx, tabId)
	workspaceId, _ := wstore.DBFindWorkspaceForTabId(ctx, tabId)
	if tab != nil && workspaceId != "" && len(tab.BlockIds) == 1 && tab.BlockIds[0] == blockId {
		ws, _ := GetWorkspace(ctx, workspaceId)
		// The workspace's last tab stays: closing it would close the window.
		if ws != nil && len(ws.TabIds) > 1 {
			return closeTabOf(ctx, workspaceId, tabId)
		}
	}
	ctx = waveobj.ContextWithUpdates(ctx)
	if err := DeleteBlock(ctx, blockId, false); err != nil {
		return err
	}
	QueueLayoutActionForTab(ctx, tabId, waveobj.LayoutActionData{ActionType: LayoutActionDataType_Remove, BlockId: blockId})
	wps.Broker.SendUpdateEvents(waveobj.ContextGetUpdatesRtn(ctx))
	return nil
}

// ReleaseAgentTerminal gives the terminal of an agent MoltenTerm started back to the developer, once a human typed in it
// (#3108, AC-9): it is his terminal now, not a session of MoltenTerm's. Its tab shows among the views again, and neither
// the terminal nor its tab carries the keys that made it a session (blockKeys, tabKeys), so it is an ordinary terminal that
// he can see and close. blockSet is what the terminal carries instead, in the same write as the keys it drops: the key that
// keeps its agent's requests the developer's alone (molten.ReleasedSessionMetaKey), so that no moment holds a terminal
// that is neither his session nor marked. It activates no tab and moves no focus: the window keeps showing what it shows.
// Every step can be repeated, so a failure part-way is made good by calling it again; the tab is shown first, so no
// terminal is left unseen.
func ReleaseAgentTerminal(ctx context.Context, blockId string, blockKeys []string, blockSet waveobj.MetaMapType, tabKeys []string) error {
	tabId, err := wstore.DBFindTabForBlockId(ctx, blockId)
	if err != nil || tabId == "" {
		return fmt.Errorf("the terminal %s is in no tab: %v", blockId, err)
	}
	workspaceId, err := wstore.DBFindWorkspaceForTabId(ctx, tabId)
	if err != nil || workspaceId == "" {
		return fmt.Errorf("the tab %s is in no workspace: %v", tabId, err)
	}
	ctx = waveobj.ContextWithUpdates(ctx)
	ws, err := GetWorkspace(ctx, workspaceId)
	if err != nil {
		return err
	}
	if molten.RevealTab(ws, tabId) {
		if err := wstore.DBUpdate(ctx, ws); err != nil {
			return err
		}
	}
	if err := wstore.UpdateObjectMeta(ctx, waveobj.MakeORef(waveobj.OType_Tab, tabId), droppedKeys(tabKeys), false); err != nil {
		return err
	}
	blockMeta := droppedKeys(blockKeys)
	for key, value := range blockSet {
		blockMeta[key] = value
	}
	if err := wstore.UpdateObjectMeta(ctx, waveobj.MakeORef(waveobj.OType_Block, blockId), blockMeta, false); err != nil {
		return err
	}
	wps.Broker.SendUpdateEvents(waveobj.ContextGetUpdatesRtn(ctx))
	SendWaveObjUpdate(waveobj.MakeORef(waveobj.OType_Workspace, workspaceId))
	SendWaveObjUpdate(waveobj.MakeORef(waveobj.OType_Tab, tabId))
	SendWaveObjUpdate(waveobj.MakeORef(waveobj.OType_Block, blockId))
	return nil
}

func droppedKeys(keys []string) waveobj.MetaMapType {
	rtn := waveobj.MetaMapType{}
	for _, key := range keys {
		rtn[key] = nil
	}
	return rtn
}

func moltenRevealTab(ws *waveobj.Workspace, tabId string) {
	molten.RevealTab(ws, tabId)
}

// moltenHideLeftOwnTab hides Brokk's tab again once the developer leaves it (FR-BOSS-009, AC26, #2033): he may have been
// shown it on purpose, and it never stays among the views.
func moltenHideLeftOwnTab(ctx context.Context, ws *waveobj.Workspace, left string, next string) {
	if left == "" || left == next {
		return
	}
	tab, _ := wstore.DBGet[*waveobj.Tab](ctx, left)
	if tab == nil {
		return
	}
	molten.HideLeftOwnTab(ws, left, tab.Meta, next)
}

// moltenRememberActiveTab keeps the active tab in the workspace's history before next replaces it (#1345).
func moltenRememberActiveTab(ws *waveobj.Workspace, next string) {
	molten.RememberActiveTab(ws, next)
}

// The tab bars send the tabs they show: the hidden tabs and the other projects' views are put back (#1760). A reorder
// never removes a tab: a list is a stale picture of the strip (a drag in the sidebar, a tab bar's debounce), so any tab
// of the workspace it leaves out goes at the end, and an id the workspace no longer holds is dropped, never added back.
func moltenKeepHiddenTabs(ws *waveobj.Workspace, tabIds []string) []string {
	rtn := moltenKeepOtherProjectTabs(ws, molten.KeepHiddenTabs(ws, tabIds))
	rtn = slices.DeleteFunc(rtn, func(id string) bool { return !slices.Contains(ws.TabIds, id) })
	for _, id := range ws.TabIds {
		if !slices.Contains(rtn, id) {
			rtn = append(rtn, id)
		}
	}
	return rtn
}

// moltenForgetClosedTabs drops the closed tabs (no longer in ws.TabIds) from the hidden list and from the project maps.
func moltenForgetClosedTabs(ws *waveobj.Workspace) {
	if _, ok := ws.Meta[molten.HiddenTabsMetaKey]; ok {
		molten.SetHiddenTabIds(ws, molten.HiddenTabIds(ws))
	}
	moltenPruneProjectMaps(ws)
}

// moltenNextActiveTab is the tab shown once the active tab at idx (already out of ws.TabIds) is closed: a shown tab
// near it. When only hidden tabs remain they are revealed: the developer closed every other tab, and the agents' tabs
// say why they are there. A tab opened from another tab goes back to that tab when it is still shown (#892); any other
// goes back to the view shown before it (#1345).
func moltenNextActiveTab(ws *waveobj.Workspace, idx int, closed *waveobj.Tab) string {
	hidden := molten.HiddenTabIds(ws)
	// #1760: the next view is one of the closed view's own project; another project's views are skipped like hidden ones
	// and only chosen when the project has no view left.
	closedProject := ""
	if closed != nil {
		closedProject = moltenProjectOfTab(ws, closed.OID)
	}
	other := moltenOtherProjectTabs(ws, closedProject)
	hidden = append(slices.Clone(hidden), other...)
	moltenForgetClosedTabs(ws)
	if len(ws.TabIds) == 0 {
		return ""
	}
	if closed != nil {
		if opener := molten.ShownOpener(ws.TabIds, hidden, closed.Meta.GetString(molten.OpenerTabMetaKey, "")); opener != "" {
			return opener
		}
	}
	if previous := molten.PreviousShownTab(ws, hidden); previous != "" {
		return previous
	}
	if next := molten.VisibleNeighbour(ws.TabIds, hidden, idx); next != "" {
		return next
	}
	molten.SetHiddenTabIds(ws, nil)
	return ws.TabIds[max(0, min(idx-1, len(ws.TabIds)-1))]
}
