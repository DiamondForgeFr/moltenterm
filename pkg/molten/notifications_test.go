// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package molten

import (
	"encoding/json"
	"reflect"
	"sort"
	"strings"
	"testing"
	"time"

	"github.com/wavetermdev/waveterm/pkg/molten/uimsg"
	"github.com/wavetermdev/waveterm/pkg/waveobj"
)

func notif(fields map[string]any) map[string]any {
	value := map[string]any{"source": "build", "title": "t", "kind": "info", "time": float64(1), "read": false}
	for k, v := range fields {
		value[k] = v
	}
	return value
}

func TestNotificationPublishAddsAndUpdatesByKey(t *testing.T) {
	now := time.UnixMilli(1000)
	ready := NotificationInput{Key: "build:gold", Source: "build", Title: "Gold is ready", Message: "Build 9c425c4",
		Actions: []NotificationAction{{Id: "reveal", Label: "Show in folder", Kind: "gesture", Gesture: "path:reveal", Lasting: true}}}
	update := NotificationPublishUpdate(nil, ready, now, "a")
	value, _ := update["molten:notif:a"].(map[string]any)
	if value["key"] != "build:gold" || value["time"] != float64(1000) || value["updated"] != float64(1000) || value["read"] != false {
		t.Fatalf("new notification: %+v", value)
	}
	meta := waveobj.MetaMapType{"molten:notif:a": func() map[string]any {
		v := map[string]any{}
		for k, x := range value {
			v[k] = x
		}
		v["read"] = true
		return v
	}()}
	// Through JSON, as the meta comes back from the database.
	if NotificationPublishUpdate(roundTrip(t, meta), ready, now.Add(time.Second), "b") != nil {
		t.Fatal("the same content must change nothing")
	}
	ready.Message = "Build 1234567"
	changed := NotificationPublishUpdate(roundTrip(t, meta), ready, now.Add(2*time.Second), "b")
	got, _ := changed["molten:notif:a"].(map[string]any)
	if len(changed) != 1 || got["message"] != "Build 1234567" || got["read"] != false || got["updated"] != float64(3000) || got["time"] != float64(1000) {
		t.Fatalf("changed content updates in place and is unread again: %+v", changed)
	}
}

func TestNotificationUpdateDropsTheCodesItReplaces(t *testing.T) {
	now := time.UnixMilli(1000)
	coded := NotificationInput{Key: "k", Source: "build", Title: "Gold is built", TitleText: uimsg.Make("notif.build.builtTitle", "name", "Gold"),
		Message: "Build 1 finished.", MessageText: uimsg.Make("notif.build.finished", "sha", "1"), Boss: true}
	meta := roundTrip(t, waveobj.MetaMapType(NotificationPublishUpdate(nil, coded, now, "a")))
	stored, _ := meta["molten:notif:a"].(map[string]any)
	if stored["titletext"] == nil || stored["messagetext"] == nil || stored["boss"] != true {
		t.Fatalf("the codes and Brokk's flag are stored with the notification: %+v", stored)
	}
	plain := NotificationInput{Key: "k", Source: "build", Title: "Gold", Message: "an agent's words"}
	got, _ := NotificationPublishUpdate(meta, plain, now.Add(time.Second), "b")["molten:notif:a"].(map[string]any)
	if got == nil || got["title"] != "Gold" || got["titletext"] != nil || got["messagetext"] != nil || got["boss"] != nil {
		t.Fatalf("an update without codes keeps none of the old ones: %+v", got)
	}
}

func TestNotificationResolveThenNewEpisode(t *testing.T) {
	now := time.UnixMilli(5000)
	meta := waveobj.MetaMapType{"molten:notif:a": notif(map[string]any{"key": "k"}), "molten:notif:b": notif(map[string]any{"key": "other"})}
	update := NotificationResolveUpdate(meta, "k", now)
	if len(update) != 1 || update["molten:notif:a"].(map[string]any)["resolved"] != float64(5000) {
		t.Fatalf("resolve: %+v", update)
	}
	meta["molten:notif:a"] = update["molten:notif:a"]
	next := NotificationPublishUpdate(meta, NotificationInput{Key: "k", Source: "build", Title: "again"}, now, "c")
	if _, ok := next["molten:notif:c"]; !ok {
		t.Fatalf("a resolved key starts a new notification: %+v", next)
	}
}

func TestNotificationResolveExcept(t *testing.T) {
	now := time.UnixMilli(7000)
	meta := waveobj.MetaMapType{
		"molten:notif:a": notif(map[string]any{"source": "deps", "key": "molten:deps:/site:app"}),
		"molten:notif:b": notif(map[string]any{"source": "deps", "key": "molten:deps:/site:gone"}),
		"molten:notif:c": notif(map[string]any{"source": "deps", "key": "molten:deps:/old:app", "resolved": float64(1)}),
		"molten:notif:d": notif(map[string]any{"key": "build:gold"}),
	}
	update := NotificationResolveExceptUpdate(meta, "molten:deps:", map[string]bool{"molten:deps:/site:app": true}, now)
	if len(update) != 1 || update["molten:notif:b"].(map[string]any)["resolved"] != float64(7000) {
		t.Fatalf("only the open notification of the prefix that is not kept is resolved: %+v", update)
	}
	if len(NotificationResolveExceptUpdate(meta, "", nil, now)) != 0 {
		t.Fatal("no prefix, nothing resolved")
	}
	if NotificationSubjects["deps"] != "dependencies" {
		t.Fatal("the dependencies are a subject of their own")
	}
	if NotificationSubjects["download"] != "downloads" {
		t.Fatal("the downloads are a subject of their own")
	}
}

func TestNotificationDownloadsFollowTheirSubjectButAFailureIsAlwaysTold(t *testing.T) {
	now := time.UnixMilli(5000)
	meta := waveobj.MetaMapType{NotificationPrefsMetaKey: map[string]any{"downloads": NotificationDeliverOff}}
	if update := NotificationPublishUpdate(meta, NotificationInput{Source: "download", Title: "Download finished", Kind: "success"}, now, "a"); update != nil {
		t.Fatalf("a finished download is not kept once the subject is off: %v", update)
	}
	if update := NotificationPublishUpdate(meta, NotificationInput{Source: "download", Title: "Download interrupted", Kind: "error"}, now, "b"); update == nil {
		t.Fatal("a failed download is always told")
	}
}

func TestNotificationKeepDismissed(t *testing.T) {
	now := time.UnixMilli(9000)
	input := NotificationInput{Key: "molten:deps:/site:app", Source: "deps", Kind: "warning", Title: "site is behind app", Message: "m", KeepDismissed: true}
	meta := waveobj.MetaMapType{
		"molten:notif:a": notif(map[string]any{"source": "deps", "key": input.Key, "kind": "warning", "title": input.Title, "message": "m", "updated": float64(5000), "archived": float64(6000)}),
	}
	if update := NotificationPublishUpdate(meta, input, now, "new"); len(update) != 0 {
		t.Fatalf("an archived notification saying the same stays archived: %+v", update)
	}
	changed := input
	changed.Message = "a later change"
	if update := NotificationPublishUpdate(meta, changed, now, "new"); update["molten:notif:new"] == nil {
		t.Fatalf("a new situation is told again: %+v", update)
	}
	plain := input
	plain.KeepDismissed = false
	if update := NotificationPublishUpdate(meta, plain, now, "new"); update["molten:notif:new"] == nil {
		t.Fatalf("other publishers open a new episode: %+v", update)
	}
}

// The log watch's cards (FR-BOSS-012, #2336): Quiet publishes them already read, so no toast shows them, new or
// updated; RefreshOnly brings an open one up to date and never makes one that is archived or missing come back.
func TestNotificationQuietAndRefreshOnly(t *testing.T) {
	now := time.UnixMilli(9000)
	card := NotificationInput{Key: "logwatch:abc", Source: "logwatch", Kind: "error", Title: "A new panic in the log", Message: "once", Quiet: true}
	update := NotificationPublishUpdate(nil, card, now, "a")
	value, _ := update["molten:notif:a"].(map[string]any)
	if value["read"] != true || value["quiet"] != nil || value["refreshonly"] != nil {
		t.Fatalf("a quiet card: %+v", value)
	}
	refresh := card
	refresh.RefreshOnly = true
	refresh.Message = "3 times"
	if update := NotificationPublishUpdate(nil, refresh, now, "b"); update != nil {
		t.Fatalf("a refresh with no card open published %+v", update)
	}
	meta := roundTrip(t, waveobj.MetaMapType(update))
	changed := NotificationPublishUpdate(meta, refresh, now.Add(time.Second), "b")
	got, _ := changed["molten:notif:a"].(map[string]any)
	if len(changed) != 1 || got["message"] != "3 times" || got["read"] != true {
		t.Fatalf("a refresh of the open card: %+v", changed)
	}
	archived := waveobj.MetaMapType{"molten:notif:a": notif(map[string]any{"source": "logwatch", "key": card.Key, "title": card.Title,
		"message": "once", "updated": float64(5000), "archived": float64(6000)})}
	if update := NotificationPublishUpdate(archived, refresh, now, "c"); update != nil {
		t.Fatalf("a refresh brought back an archived card: %+v", update)
	}
	if update := NotificationPublishUpdate(archived, card, now, "c"); update["molten:notif:c"] == nil {
		t.Fatalf("a new card after the archived one: %+v", update)
	}
}

func TestNotificationRetention(t *testing.T) {
	now := time.UnixMilli(NotificationClosedRetention.Milliseconds() + 10000)
	recent := float64(now.UnixMilli() - 100)
	meta := waveobj.MetaMapType{
		"molten:notif:old":     notif(map[string]any{"read": true}),
		"molten:notif:openOld": notif(map[string]any{"key": "k", "read": true}),
	}
	for i := 0; i < MaxClosedNotificationsPerKey+2; i++ {
		meta["molten:notif:r"+string(rune('a'+i))] = notif(map[string]any{"key": "same", "time": recent + float64(i), "resolved": recent + float64(i)})
	}
	update := NotificationPublishUpdate(meta, NotificationInput{Source: "agent", Title: "bell"}, now, "new")
	var dropped []string
	for k, v := range update {
		if v == nil {
			dropped = append(dropped, strings.TrimPrefix(k, NotificationKeyPrefix))
		}
	}
	want := []string{"old", "ra", "rb"}
	if !reflect.DeepEqual(sortedStrings(dropped), want) {
		t.Fatalf("dropped %v, want %v (open ones never dropped)", dropped, want)
	}
}

func TestNotificationAgentDoneFoldsItsWaiting(t *testing.T) {
	now := time.UnixMilli(1000)
	meta := waveobj.MetaMapType{
		"molten:notif:wait":  notif(map[string]any{"source": "agent", "kind": "warning", "blockid": "b1", "title": "Margaux is waiting for you"}),
		"molten:notif:other": notif(map[string]any{"source": "agent", "kind": "warning", "blockid": "b2"}),
		"molten:notif:shell": notif(map[string]any{"source": "sessions", "kind": "warning", "blockid": "b1"}),
	}
	update := NotificationPublishUpdate(meta, NotificationInput{Source: "agent", Kind: "success", Title: "Margaux finished", BlockId: "b1"}, now, "done")
	var keys []string
	for k := range update {
		keys = append(keys, strings.TrimPrefix(k, NotificationKeyPrefix))
	}
	if want := []string{"done", "wait"}; !reflect.DeepEqual(sortedStrings(keys), want) {
		t.Fatalf("update touches %v, want %v", keys, want)
	}
	folded, _ := update["molten:notif:wait"].(map[string]any)
	if folded["resolved"] != float64(1000) || folded["archived"] != float64(1000) || folded["read"] != true || folded["title"] != "Margaux is waiting for you" {
		t.Fatalf("the outdated waiting is folded: %v", folded)
	}
}

func TestNotificationSessionsShareTheAgentsSubject(t *testing.T) {
	meta := waveobj.MetaMapType{NotificationPrefsMetaKey: map[string]any{"agents": "off"}}
	if update := NotificationPublishUpdate(meta, NotificationInput{Source: "sessions", Kind: "info", Title: "kept"}, time.UnixMilli(1), "a"); update != nil {
		t.Fatalf("agents are off, the sessions' news follows: %v", update)
	}
}

func TestNotificationActionsCapped(t *testing.T) {
	input := NotificationInput{Source: "build", Title: "t", Actions: []NotificationAction{{Id: "a", Label: "A", Kind: "open"}, {Id: "b", Label: "B", Kind: "open"}, {Id: "c", Label: "C", Kind: "open"}, {Id: "d", Label: "D", Kind: "open"}}}
	value := NotificationPublishUpdate(nil, input, time.UnixMilli(1), "x")["molten:notif:x"].(map[string]any)
	if actions, _ := value["actions"].([]any); len(actions) != MaxNotificationActions {
		t.Fatalf("actions: %+v", value["actions"])
	}
}

func roundTrip(t *testing.T, meta waveobj.MetaMapType) waveobj.MetaMapType {
	t.Helper()
	data, err := json.Marshal(meta)
	if err != nil {
		t.Fatal(err)
	}
	var rtn waveobj.MetaMapType
	if err := json.Unmarshal(data, &rtn); err != nil {
		t.Fatal(err)
	}
	return rtn
}

func sortedStrings(s []string) []string {
	sort.Strings(s)
	return s
}

// The user's report on #409: every subject off but MoltenTerm updates, and agents' waiting and done still filled
// the center.
func TestNotificationOffKeepsNothingOfAnAgent(t *testing.T) {
	now := time.UnixMilli(1000)
	meta := waveobj.MetaMapType{NotificationPrefsMetaKey: map[string]any{
		"agents": "off", "builds": "off", "ci": "off", "releases": "off", "mods": "off", "dependencies": "off", "updates": "notify",
	}}
	for _, kind := range []string{"warning", "success", "info", ""} {
		input := NotificationInput{Source: "agent", Kind: kind, Title: "Codex is waiting for you", BlockId: "b"}
		if update := NotificationPublishUpdate(meta, input, now, "a"); update != nil {
			t.Fatalf("agents are off, a %q is kept: %v", kind, update)
		}
	}
	fail := NotificationPublishUpdate(meta, NotificationInput{Source: "agent", Kind: "error", Title: "Codex stopped"}, now, "e")
	if v, _ := fail["molten:notif:e"].(map[string]any); v == nil || v["read"] != false {
		t.Fatalf("a genuine error is still told: %v", fail)
	}
	update := NotificationPublishUpdate(meta, NotificationInput{Source: "moltenterm", Title: "Gold ready"}, now, "u")
	if v, _ := update["molten:notif:u"].(map[string]any); v == nil || v["read"] != false {
		t.Fatalf("updates notify: %v", update)
	}
}

func TestNotificationDeliveryFollowsTheSubjectsChoice(t *testing.T) {
	now := time.UnixMilli(1000)
	meta := waveobj.MetaMapType{NotificationPrefsMetaKey: map[string]any{"builds": "off", "agents": "quiet"}}
	if update := NotificationPublishUpdate(meta, NotificationInput{Source: "build", Title: "built"}, now, "a"); update != nil {
		t.Fatalf("builds are off: %v", update)
	}
	if warn := NotificationPublishUpdate(meta, NotificationInput{Source: "build", Kind: "warning", Title: "slow"}, now, "b"); warn != nil {
		t.Fatalf("off keeps no warning either (#409): %v", warn)
	}
	fail := NotificationPublishUpdate(meta, NotificationInput{Source: "build", Kind: "error", Title: "stopped"}, now, "c")
	if v, _ := fail["molten:notif:c"].(map[string]any); v == nil || v["read"] != false {
		t.Fatalf("an error is always told: %v", fail)
	}
	agent := NotificationPublishUpdate(meta, NotificationInput{Source: "agent", Title: "done"}, now, "d")
	if v, _ := agent["molten:notif:d"].(map[string]any); v == nil || v["read"] != true {
		t.Fatalf("agents are quiet: kept, already read: %v", agent)
	}
	quietWarn := NotificationPublishUpdate(meta, NotificationInput{Source: "agent", Kind: "warning", Title: "waiting"}, now, "f")
	if v, _ := quietWarn["molten:notif:f"].(map[string]any); v == nil || v["read"] != true {
		t.Fatalf("a quiet subject keeps its warning, already read: %v", quietWarn)
	}
	other := NotificationPublishUpdate(meta, NotificationInput{Source: "ci", Title: "green"}, now, "e")
	if v, _ := other["molten:notif:e"].(map[string]any); v == nil || v["read"] != false {
		t.Fatalf("an unchosen subject notifies: %v", other)
	}
}
