# GitHub fixtures (#2850)

The collector reads GitHub with one GraphQL query and one REST read per run list (`github_graphql.go`, `github_runs.go`),
and turns the answers into what `gh ... --json` prints, because the panels read those fields. These files pin that
shape to the real gh.

- `*.response.json` is a GitHub answer (GraphQL, or REST for `actions_*`), invented, with the nulls and the actors
  (a user, a bot, a deleted account) that the shapes depend on.
- `*.gh.json` is what gh 2.106.0 printed for that answer: gh ran against a local stand-in server that served the
  response (`GH_HOST=github.localhost`, an `HTTP_PROXY` to the stand-in, a fake token), with the fields the collector
  asks for. They are gh's output, not what this code expects of it. A new gh that prints something else shows in
  `github_graphql_test.go` and `github_runs_test.go`; then regenerate them the same way.
- `api_include_*.txt` is what `gh api --include` printed for a 200 and for a conditional request answered 304 (stdout
  only: gh prints `gh: HTTP 304` on stderr and exits 1). gh ends each header line with `\r\n`; git keeps the files with
  `\n`, and the test reads both forms.

Nothing here comes from a real repository.
