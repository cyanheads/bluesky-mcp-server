# bluesky-mcp-server - Directory Structure

Generated on: 2026-12-14 23:16:12

```text
bluesky-mcp-server/
├── .claude-plugin/
│   └── plugin.json
├── .codex-plugin/
│   ├── mcp.json
│   └── plugin.json
├── .github/
│   ├── ISSUE_TEMPLATE/
│   │   ├── bug_report.yml
│   │   ├── config.yml
│   │   └── feature_request.yml
│   ├── workflows/
│   │   └── codeql.yml
│   ├── CODE_OF_CONDUCT.md
│   ├── CONTRIBUTING.md
│   ├── FUNDING.yml
│   └── SECURITY.md
├── .vscode/
│   ├── extensions.json
│   └── settings.json
├── changelog/
│   ├── 0.1.x/
│   ├── 0.2.x/
│   ├── 0.3.x/
│   ├── 0.4.x/
│   ├── 0.5.x/
│   ├── 0.6.x/
│   ├── 0.7.x/
│   ├── 0.8.x/
│   ├── 0.9.x/
│   └── template.md
├── docs/
│   ├── design.md
│   └── idea.md
├── framework-skills/
│   ├── add-app-tool/
│   │   └── SKILL.md
│   ├── add-prompt/
│   │   └── SKILL.md
│   ├── add-resource/
│   │   └── SKILL.md
│   ├── add-service/
│   │   └── SKILL.md
│   ├── add-skill/
│   │   └── SKILL.md
│   ├── add-test/
│   │   └── SKILL.md
│   ├── add-tool/
│   │   └── SKILL.md
│   ├── api-auth/
│   │   └── SKILL.md
│   ├── api-canvas/
│   │   └── SKILL.md
│   ├── api-config/
│   │   └── SKILL.md
│   ├── api-context/
│   │   └── SKILL.md
│   ├── api-errors/
│   │   └── SKILL.md
│   ├── api-linter/
│   │   └── SKILL.md
│   ├── api-mirror/
│   │   └── SKILL.md
│   ├── api-services/
│   │   ├── references/
│   │   │   ├── graph.md
│   │   │   ├── llm.md
│   │   │   └── speech.md
│   │   └── SKILL.md
│   ├── api-telemetry/
│   │   └── SKILL.md
│   ├── api-testing/
│   │   └── SKILL.md
│   ├── api-utils/
│   │   ├── references/
│   │   │   ├── formatting.md
│   │   │   ├── parsing.md
│   │   │   └── security.md
│   │   └── SKILL.md
│   ├── api-workers/
│   │   └── SKILL.md
│   ├── code-simplifier/
│   │   └── SKILL.md
│   ├── design-mcp-server/
│   │   └── SKILL.md
│   ├── field-test/
│   │   └── SKILL.md
│   ├── git-wrapup/
│   │   └── SKILL.md
│   ├── maintenance/
│   │   └── SKILL.md
│   ├── orchestrations/
│   │   ├── workflows/
│   │   │   ├── field-test-fix.md
│   │   │   ├── fix-wrapup-release.md
│   │   │   ├── greenfield-build.md
│   │   │   └── maintenance-release.md
│   │   └── SKILL.md
│   ├── polish-docs-meta/
│   │   ├── references/
│   │   │   ├── agent-protocol.md
│   │   │   ├── package-meta.md
│   │   │   ├── readme.md
│   │   │   └── server-json.md
│   │   └── SKILL.md
│   ├── release-and-publish/
│   │   └── SKILL.md
│   ├── release-pr-review/
│   │   └── SKILL.md
│   ├── report-issue-framework/
│   │   └── SKILL.md
│   ├── report-issue-local/
│   │   └── SKILL.md
│   ├── security-pass/
│   │   └── SKILL.md
│   ├── setup/
│   │   └── SKILL.md
│   ├── techniques/
│   │   ├── references/
│   │   │   └── outline-on-overflow.md
│   │   └── SKILL.md
│   ├── tool-defs-analysis/
│   │   └── SKILL.md
│   └── README.md
├── scripts/
│   ├── build-changelog.ts
│   ├── build.ts
│   ├── check-dependency-specifiers.ts
│   ├── check-docs-sync.ts
│   ├── check-framework-antipatterns.ts
│   ├── check-skill-versions.ts
│   ├── check-skills-sync.ts
│   ├── clean-mcpb.ts
│   ├── clean.ts
│   ├── devcheck.ts
│   ├── install-otel.ts
│   ├── lint-mcp.ts
│   ├── lint-packaging.ts
│   ├── list-skills.ts
│   ├── prune-musl-packages.ts
│   ├── release-github.ts
│   └── tree.ts
├── skills/
│   └── bluesky-guide/
│       └── SKILL.md
├── src/
│   ├── config/
│   │   └── server-config.ts
│   ├── mcp-server/
│   │   ├── prompts/
│   │   │   └── definitions/
│   │   ├── resources/
│   │   │   └── definitions/
│   │   │       └── bsky-profile.resource.ts
│   │   ├── tools/
│   │   │   ├── definitions/
│   │   │   │   ├── bsky-get-author-feed.tool.ts
│   │   │   │   ├── bsky-get-feed.tool.ts
│   │   │   │   ├── bsky-get-follows.tool.ts
│   │   │   │   ├── bsky-get-list.tool.ts
│   │   │   │   ├── bsky-get-post-interactions.tool.ts
│   │   │   │   ├── bsky-get-post-quotes.tool.ts
│   │   │   │   ├── bsky-get-post-thread.tool.ts
│   │   │   │   ├── bsky-get-profile.tool.ts
│   │   │   │   ├── bsky-get-profiles.tool.ts
│   │   │   │   ├── bsky-get-trending.tool.ts
│   │   │   │   ├── bsky-search-actors.tool.ts
│   │   │   │   ├── bsky-search-feeds.tool.ts
│   │   │   │   └── bsky-search-posts.tool.ts
│   │   │   ├── post-format.ts
│   │   │   ├── profile-format.ts
│   │   │   ├── read-limits.ts
│   │   │   └── response-budget.ts
│   │   └── server-surface.ts
│   ├── services/
│   │   └── bluesky/
│   │       ├── at-syntax.ts
│   │       ├── bluesky-service.ts
│   │       ├── collection-records.ts
│   │       ├── lookup-profile.ts
│   │       ├── post-facets.ts
│   │       ├── profile-view.ts
│   │       ├── search-session.ts
│   │       ├── types.ts
│   │       └── xrpc.ts
│   └── index.ts
├── tests/
│   ├── config/
│   │   └── server-config.test.ts
│   ├── mcp-server/
│   │   ├── resources/
│   │   │   └── definitions/
│   │   │       └── bsky-profile.resource.test.ts
│   │   ├── tools/
│   │   │   ├── definitions/
│   │   │   │   ├── bsky-get-author-feed.paging.test.ts
│   │   │   │   ├── bsky-get-author-feed.tool.test.ts
│   │   │   │   ├── bsky-get-feed.tool.test.ts
│   │   │   │   ├── bsky-get-follows.paging.test.ts
│   │   │   │   ├── bsky-get-follows.tool.test.ts
│   │   │   │   ├── bsky-get-list.tool.test.ts
│   │   │   │   ├── bsky-get-post-interactions.tool.test.ts
│   │   │   │   ├── bsky-get-post-quotes.tool.test.ts
│   │   │   │   ├── bsky-get-post-thread.budget.test.ts
│   │   │   │   ├── bsky-get-post-thread.tool.test.ts
│   │   │   │   ├── bsky-get-profile.tool.test.ts
│   │   │   │   ├── bsky-get-trending.paging.test.ts
│   │   │   │   ├── bsky-get-trending.tool.test.ts
│   │   │   │   ├── bsky-search-actors.paging.test.ts
│   │   │   │   ├── bsky-search-actors.tool.test.ts
│   │   │   │   ├── bsky-search-feeds.tool.test.ts
│   │   │   │   ├── bsky-search-posts.auth.test.ts
│   │   │   │   ├── bsky-search-posts.params.test.ts
│   │   │   │   └── bsky-search-posts.tool.test.ts
│   │   │   ├── budget-fixtures.ts
│   │   │   ├── facets.test.ts
│   │   │   ├── markdown-escaping.test.ts
│   │   │   ├── post-format.test.ts
│   │   │   ├── profile-links.test.ts
│   │   │   ├── profile-lookup.test.ts
│   │   │   ├── quote-boundaries.test.ts
│   │   │   ├── response-budget.characterization.test.ts
│   │   │   ├── response-budget.paged.test.ts
│   │   │   └── response-budget.test.ts
│   │   ├── empty-page-cursor.test.ts
│   │   ├── input-forms.test.ts
│   │   └── tool-surface.test.ts
│   ├── prompts/
│   ├── resources/
│   ├── scripts/
│   │   └── bundle-agent-docs.test.ts
│   ├── services/
│   │   └── bluesky/
│   │       ├── at-syntax.test.ts
│   │       ├── bluesky-service.http.test.ts
│   │       ├── bluesky-service.test.ts
│   │       └── verification.http.test.ts
│   ├── tools/
│   └── entrypoint.test.ts
├── .dockerignore
├── .env.example
├── .gitattributes
├── .gitignore
├── .mcpbignore
├── AGENTS.md
├── biome.json
├── bun.lock
├── bunfig.toml
├── CHANGELOG.md
├── CLAUDE.md
├── devcheck.config.json
├── Dockerfile
├── LICENSE
├── manifest.json
├── mcp.json
├── package.json
├── plugin.json
├── README.md
├── server.json
├── tsconfig.build.json
├── tsconfig.json
├── tsconfig.scripts.json
└── vitest.config.ts
```

_Note: This tree excludes files and directories matched by .gitignore and default patterns._
