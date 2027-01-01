// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package molten

import (
	"encoding/json"
	"sort"
	"strings"
	"time"

	"github.com/wavetermdev/waveterm/pkg/molten/uimsg"
	"github.com/wavetermdev/waveterm/pkg/waveobj"
)

// What wavesrv publishes in the notification center (FR-MC-010, DS-MC-009): the same rules as
// frontend/moltenterm-shell/notifications-model.ts, which the windows apply to what they publish. Keep both in step.

// must match frontend/moltenterm-shell/notifications-model.ts
const (
	NotificationKeyPrefix        = "molten:notif:"
	MaxNotifications             = 500
	NotificationClosedRetention  = 30 * 24 * time.Hour
	MaxClosedNotificationsPerKey = 20
	// Three since #276: the ask-once notification of the sleep policy offers its three modes.
	MaxNotificationActions = 3
)

// The title codes the window translates (#727), with TitleVars as the key's placeholders; must match
// NotificationTitleKeys in frontend/moltenterm-shell/notifications-model.ts.
const (
	NotificationTitleAgentWaiting = "agentwaiting"
	NotificationTitleAgentDone    = "agentdone"
	NotificationTitleBell         = "bell"
)

type NotificationAction struct {
	Id          string         `json:"id"`
	Label       string         `json:"label"`
	Kind        string         `json:"kind"`
	WorkspaceId string         `json:"workspaceid,omitempty"`
	TabId       string         `json:"tabid,omitempty"`
	BlockId     string         `json:"blockid,omitempty"`
	View        string         `json:"view,omitempty"`
	Gesture     string         `json:"gesture,omitempty"`
	Args        map[string]any `json:"args,omitempty"`
	Lasting     bool           `json:"lasting,omitempty"`
	LabelText   *uimsg.Text    `json:"labeltext,omitempty"`
}

type NotificationInput struct {
	Key       string            `json:"key,omitempty"`
	Source    string            `json:"source"`
	Title     string            `json:"title"`
	TitleCode string            `json:"titlecode,omitempty"`
	TitleVars map[string]string `json:"titlevars,omitempty"`
	// TitleText, MessageText: the title and message as the windows word them (#656), for what wavesrv writes itself.
	// An agent's words in Message are data and carry none.
	TitleText   *uimsg.Text          `json:"titletext,omitempty"`
	Message     string               `json:"message,omitempty"`
	MessageText *uimsg.Text          `json:"messagetext,omitempty"`
	Kind        string               `json:"kind,omitempty"`
	WorkspaceId string               `json:"workspaceid,omitempty"`
	TabId       string               `json:"tabid,omitempty"`
	BlockId     string               `json:"blockid,omitempty"`
	Actions     []NotificationAction `json:"actions,omitempty"`
	// Boss: it is about a request MoltenTerm sent an agent, so it carries Brokk's face, or MoltenTerm's mark when he is
	// hidden (FR-BOSS-005 AC14). A title whose code has a "boss" twin in the locales is then his, in the first person.
	Boss bool `json:"boss,omitempty"`
	// A publisher that tells its situations again on every pass (the stale dependencies) leaves one the user archived
	// alone while it says the same thing.
	KeepDismissed bool `json:"-"`
	// Quiet: published already read, whatever its subject's choice, so no toast shows it: a background fact the
	// developer reads when they look (Brokk's log watch, FR-BOSS-012).
	Quiet bool `json:"-"`
	// RefreshOnly: only brings the open notification of its key up to date; with none open (archived, resolved, never
	// published), nothing is published.
	RefreshOnly bool `json:"-"`
}

type storedNotification struct {
	id    string
	value map[string]any
}

func (n storedNotification) str(key string) string {
	s, _ := n.value[key].(string)
	return s
}

func (n storedNotification) num(key string) (float64, bool) {
	f, ok := n.value[key].(float64)
	return f, ok
}

func (n storedNotification) updated() float64 {
	if f, ok := n.num("updated"); ok {
		return f
	}
	f, _ := n.num("time")
	return f
}

func (n storedNotification) read() bool {
	b, _ := n.value["read"].(bool)
	return b
}

func (n storedNotification) closedMark() bool {
	_, resolved := n.num("resolved")
	_, archived := n.num("archived")
	return resolved || archived
}

// open: neither resolved nor archived; without a key it is one moment, open until read.
func (n storedNotification) open() bool {
	if n.closedMark() {
		return false
	}
	if n.str("key") != "" {
		return true
	}
	return !n.read()
}

func readStoredNotifications(meta waveobj.MetaMapType) []storedNotification {
	var rtn []storedNotification
	for key, value := range meta {
		if !strings.HasPrefix(key, NotificationKeyPrefix) {
			continue
		}
		m, ok := value.(map[string]any)
		if !ok {
			continue
		}
		rtn = append(rtn, storedNotification{id: strings.TrimPrefix(key, NotificationKeyPrefix), value: m})
	}
	return rtn
}

func capActions(actions []NotificationAction) []NotificationAction {
	if len(actions) > MaxNotificationActions {
		return actions[:MaxNotificationActions]
	}
	return actions
}

func payloadOf(kind string, title string, message string, actions []NotificationAction) string {
	if kind == "" {
		kind = "info"
	}
	if actions == nil {
		actions = []NotificationAction{}
	}
	data, _ := json.Marshal(struct {
		Kind    string               `json:"kind"`
		Title   string               `json:"title"`
		Message string               `json:"message"`
		Actions []NotificationAction `json:"actions"`
	}{kind, title, message, capActions(actions)})
	return string(data)
}

func storedPayload(n storedNotification) string {
	var actions []NotificationAction
	if raw, ok := n.value["actions"]; ok {
		data, _ := json.Marshal(raw)
		json.Unmarshal(data, &actions)
	}
	return payloadOf(n.str("kind"), n.str("title"), n.str("message"), actions)
}

// notificationPruneIds returns what the retention rule drops: closed notifications past their time, beyond
// MaxClosedNotificationsPerKey for their key, then the oldest closed ones while the total is above MaxNotifications.
// An open notification is never dropped.
func notificationPruneIds(entries []storedNotification, now time.Time) []string {
	var closed []storedNotification
	for _, n := range entries {
		if !n.open() {
			closed = append(closed, n)
		}
	}
	sort.SliceStable(closed, func(i, j int) bool { return closed[i].updated() < closed[j].updated() })
	drop := map[string]bool{}
	nowMs := float64(now.UnixMilli())
	for _, n := range closed {
		if nowMs-n.updated() > float64(NotificationClosedRetention.Milliseconds()) {
			drop[n.id] = true
		}
	}
	byKey := map[string][]storedNotification{}
	for _, n := range closed {
		if n.str("key") == "" || drop[n.id] {
			continue
		}
		byKey[n.str("key")] = append(byKey[n.str("key")], n)
	}
	for _, group := range byKey {
		for i := 0; i < len(group)-MaxClosedNotificationsPerKey; i++ {
			drop[group[i].id] = true
		}
	}
	total := len(entries) - len(drop)
	for _, n := range closed {
		if total <= MaxNotifications {
			break
		}
		if !drop[n.id] {
			drop[n.id] = true
			total--
		}
	}
	var ids []string
	for id := range drop {
		ids = append(ids, id)
	}
	sort.Strings(ids)
	return ids
}

func inputValue(input NotificationInput) map[string]any {
	data, _ := json.Marshal(input)
	var value map[string]any
	json.Unmarshal(data, &value)
	if value["kind"] == nil {
		value["kind"] = "info"
	}
	if _, ok := value["actions"]; !ok {
		value["actions"] = []any{}
	}
	return value
}

// must match notification-rules.ts
const (
	NotificationPrefsMetaKey  = "molten:notifprefs"
	NotificationDeliverNotify = "notify"
	NotificationDeliverQuiet  = "quiet"
	NotificationDeliverOff    = "off"
)

// The subject of each source, which the user chooses to hear (FR-MC-019).
var NotificationSubjects = map[string]string{
	"agent":      "agents",
	"sessions":   "agents",
	"build":      "builds",
	"ci":         "ci",
	"release":    "releases",
	"moltenterm": "updates",
	"mod":        "mods",
	"deps":       "dependencies",
	// The downloads of the web pages, raised by the windows (FR-MC-019 AC10, #1992).
	"download": "downloads",
}

// NotificationDelivery is how a message is said, from the user's choice for its subject: an error is always told,
// anything else follows the choice. Off keeps nothing, warnings included (#409): an agent waiting is a warning, and
// keeping those quietly filled the center of a user who had turned agents off.
func NotificationDelivery(meta waveobj.MetaMapType, input NotificationInput) string {
	subject, ok := NotificationSubjects[input.Source]
	if !ok || input.Kind == "error" {
		return NotificationDeliverNotify
	}
	prefs, _ := meta[NotificationPrefsMetaKey].(map[string]any)
	chosen, _ := prefs[subject].(string)
	if chosen == NotificationDeliverQuiet || chosen == NotificationDeliverOff {
		return chosen
	}
	return NotificationDeliverNotify
}

// NotificationPublishUpdate is the client meta update that publishes a notification, or nil when the open
// notification of its key already says the same, or when the user turned its subject off. A changed one is updated
// in place and unread again, unless its subject is quiet.
func NotificationPublishUpdate(meta waveobj.MetaMapType, input NotificationInput, now time.Time, id string) waveobj.MetaMapType {
	delivery := NotificationDelivery(meta, input)
	if delivery == NotificationDeliverOff {
		return nil
	}
	read := delivery == NotificationDeliverQuiet || input.Quiet
	input.Actions = capActions(input.Actions)
	entries := readStoredNotifications(meta)
	nowMs := float64(now.UnixMilli())
	if input.Key != "" {
		for _, n := range entries {
			if n.str("key") != input.Key || !n.open() {
				continue
			}
			if storedPayload(n) == payloadOf(input.Kind, input.Title, input.Message, input.Actions) {
				return nil
			}
			value := map[string]any{}
			for k, v := range n.value {
				value[k] = v
			}
			next := inputValue(input)
			// An update without a code must not keep the code of the text it replaces.
			for _, k := range []string{"titlecode", "titlevars", "titletext", "messagetext", "boss"} {
				if _, ok := next[k]; !ok {
					delete(value, k)
				}
			}
			for k, v := range next {
				value[k] = v
			}
			value["updated"] = nowMs
			value["read"] = read
			return waveobj.MetaMapType{NotificationKeyPrefix + n.id: value}
		}
	}
	if input.RefreshOnly {
		return nil
	}
	if input.Key != "" && input.KeepDismissed && dismissedSame(entries, input) {
		return nil
	}
	value := inputValue(input)
	value["time"] = nowMs
	value["updated"] = nowMs
	value["read"] = read
	entry := storedNotification{id: id, value: value}
	update := waveobj.MetaMapType{NotificationKeyPrefix + id: value}
	for _, n := range supersededAgentWaits(entries, input) {
		folded := map[string]any{}
		for k, v := range n.value {
			folded[k] = v
		}
		folded["resolved"] = nowMs
		folded["archived"] = nowMs
		folded["read"] = true
		update[NotificationKeyPrefix+n.id] = folded
	}
	for _, dropId := range notificationPruneIds(append(entries, entry), now) {
		if dropId != id {
			update[NotificationKeyPrefix+dropId] = nil
		}
	}
	return update
}

// supersededAgentWaits are the open "waiting" notifications an agent's newer notification makes outdated (#748): the
// same terminal's agent has moved on, so the older one folds into the archive and stops offering its terminal.
// Must match supersededAgentWaits in frontend/moltenterm-shell/notifications-model.ts.
func supersededAgentWaits(entries []storedNotification, input NotificationInput) []storedNotification {
	if input.Source != "agent" || input.BlockId == "" {
		return nil
	}
	var rtn []storedNotification
	for _, n := range entries {
		if n.str("source") != "agent" || n.str("blockid") != input.BlockId || n.str("kind") != "warning" || n.closedMark() {
			continue
		}
		rtn = append(rtn, n)
	}
	return rtn
}

// dismissedSame tells whether the newest notification of the input's key was archived by the user and says the same.
func dismissedSame(entries []storedNotification, input NotificationInput) bool {
	var newest *storedNotification
	for i := range entries {
		if entries[i].str("key") == input.Key && (newest == nil || entries[i].updated() > newest.updated()) {
			newest = &entries[i]
		}
	}
	if newest == nil {
		return false
	}
	_, archived := newest.num("archived")
	_, resolved := newest.num("resolved")
	return archived && !resolved && storedPayload(*newest) == payloadOf(input.Kind, input.Title, input.Message, input.Actions)
}

// NotificationResolveExceptUpdate closes the situations of every key with the prefix that is not kept: what a
// publisher whose situations are all known at once (the stale dependencies) no longer holds open.
func NotificationResolveExceptUpdate(meta waveobj.MetaMapType, prefix string, keep map[string]bool, now time.Time) waveobj.MetaMapType {
	update := waveobj.MetaMapType{}
	if prefix == "" {
		return update
	}
	for _, n := range readStoredNotifications(meta) {
		key := n.str("key")
		if !strings.HasPrefix(key, prefix) || keep[key] || n.closedMark() {
			continue
		}
		value := map[string]any{}
		for k, v := range n.value {
			value[k] = v
		}
		value["resolved"] = float64(now.UnixMilli())
		update[NotificationKeyPrefix+n.id] = value
	}
	return update
}

// NotificationResolveUpdate closes the situation of a key: every open notification for it.
func NotificationResolveUpdate(meta waveobj.MetaMapType, key string, now time.Time) waveobj.MetaMapType {
	update := waveobj.MetaMapType{}
	if key == "" {
		return update
	}
	for _, n := range readStoredNotifications(meta) {
		if n.str("key") != key || n.closedMark() {
			continue
		}
		value := map[string]any{}
		for k, v := range n.value {
			value[k] = v
		}
		value["resolved"] = float64(now.UnixMilli())
		update[NotificationKeyPrefix+n.id] = value
	}
	return update
}
