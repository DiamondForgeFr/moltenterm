// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package mission

import (
	"encoding/json"
	"strings"
)

// The fakes of the tests that run the collector answer its one GraphQL query (#2850) with pull requests written as
// `gh pr list --json` prints them, which is how the tests have always written them: collectAnswerFromGh turns them into
// the GraphQL nodes the query would have returned, so that the collector's own conversion gives them back.

// isCollectQuery tells the collector's query from the other GraphQL calls a fake gh answers.
func isCollectQuery(args []string) bool {
	return len(args) > 1 && args[0] == "api" && args[1] == "graphql" && strings.Contains(strings.Join(args, " "), "query MoltenGithub(")
}

func collectAnswerFromGh(open string, closed string, releases string) []byte {
	asNodes := func(list string, convert func(map[string]any) map[string]any) map[string]any {
		var items []map[string]any
		if err := json.Unmarshal([]byte(list), &items); err != nil {
			panic("a fake's list is not a list of objects: " + err.Error())
		}
		nodes := []any{}
		for _, item := range items {
			nodes = append(nodes, convert(item))
		}
		return map[string]any{"nodes": nodes}
	}
	answer := map[string]any{"data": map[string]any{
		"repository": map[string]any{"nameWithOwner": "acme/app", "url": "https://github.com/acme/app",
			"prs": asNodes(open, ghqOpenNode), "releases": asNodes(releases, func(item map[string]any) map[string]any { return item })},
		"merged": asNodes(closed, ghqClosedNode),
	}}
	out, err := json.Marshal(answer)
	if err != nil {
		panic(err)
	}
	return out
}

// ghqActorNode is a gh author or merger as the query asks for it: a user has an id, a bot has none.
func ghqActorNode(value any) any {
	actor, ok := value.(map[string]any)
	if !ok {
		return nil
	}
	login, _ := actor["login"].(string)
	if bot, _ := actor["is_bot"].(bool); bot {
		return map[string]any{"login": strings.TrimPrefix(login, "app/")}
	}
	node := map[string]any{"login": login, "id": "U_" + login}
	if name, ok := actor["name"]; ok {
		node["name"] = name
	}
	return node
}

func ghqClosingNode(value any) map[string]any {
	refs, _ := value.([]any)
	nodes := []any{}
	for _, ref := range refs {
		item, _ := ref.(map[string]any)
		node := map[string]any{"id": "I_1", "number": item["number"], "url": item["url"],
			"repository": map[string]any{"id": "R_1", "name": "app", "owner": map[string]any{"id": "O_1", "login": "acme"}}}
		nodes = append(nodes, node)
	}
	return map[string]any{"nodes": nodes}
}

func ghqRollupNode(value any) map[string]any {
	entries, ok := value.([]any)
	if !ok {
		return map[string]any{"nodes": []any{}}
	}
	checks := []any{}
	for _, entry := range entries {
		item, _ := entry.(map[string]any)
		if _, status := item["context"]; status {
			checks = append(checks, map[string]any{"__typename": "StatusContext", "context": item["context"], "state": item["state"],
				"targetUrl": item["targetUrl"], "createdAt": item["startedAt"]})
			continue
		}
		check := map[string]any{"__typename": "CheckRun", "name": item["name"], "status": item["status"], "conclusion": item["conclusion"],
			"startedAt": item["startedAt"], "completedAt": item["completedAt"], "detailsUrl": item["detailsUrl"]}
		if workflow, _ := item["workflowName"].(string); workflow != "" {
			check["checkSuite"] = map[string]any{"workflowRun": map[string]any{"workflow": map[string]any{"name": workflow}}}
		}
		checks = append(checks, check)
	}
	return map[string]any{"nodes": []any{map[string]any{"commit": map[string]any{"statusCheckRollup": map[string]any{"contexts": map[string]any{"nodes": checks}}}}}}
}

func ghqOpenNode(pr map[string]any) map[string]any {
	node := map[string]any{}
	for key, value := range pr {
		node[key] = value
	}
	node["author"] = ghqActorNode(pr["author"])
	node["statusCheckRollup"] = ghqRollupNode(pr["statusCheckRollup"])
	node["closingIssuesReferences"] = ghqClosingNode(pr["closingIssuesReferences"])
	return node
}

func ghqClosedNode(pr map[string]any) map[string]any {
	node := map[string]any{}
	for key, value := range pr {
		node[key] = value
	}
	node["author"] = ghqActorNode(pr["author"])
	node["mergedBy"] = ghqActorNode(pr["mergedBy"])
	node["closingIssuesReferences"] = ghqClosingNode(pr["closingIssuesReferences"])
	return node
}
