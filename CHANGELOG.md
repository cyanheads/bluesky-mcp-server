# Changelog

All notable changes to this project. Each entry links to its full per-version file in [changelog/](changelog/).

## [0.9.0](changelog/0.9.x/0.9.0.md) — 2026-12-14

Fetch up to 25 Bluesky profiles in one request and paste bsky.app share links without the https:// prefix.

## [0.8.1](changelog/0.8.x/0.8.1.md) — 2026-11-25

Lists an account's feeds with bsky_search_feeds actor mode and likeCount, adds bookmarkCount to posts and totalReturned to bsky_get_list, and fixes bsky_get_list page notices, its advertised input root, and handle resolution.

## [0.8.0](changelog/0.8.x/0.8.0.md) — 2026-11-11 · ⚠️ Breaking

Discover Bluesky lists and starter packs, page through their members, and read list feeds.

## [0.7.0](changelog/0.7.x/0.7.0.md) — 2026-11-02

Post interactions and richer account metadata

## [0.6.0](changelog/0.6.x/0.6.0.md) — 2026-10-22

Feed discovery and richer Bluesky reads

## [0.5.2](changelog/0.5.x/0.5.2.md) — 2026-10-08

Built on mcp-ts-core 0.13.14: tool errors carry a request id, numeric and boolean strings for number and boolean inputs are repaired before validation, error data no longer carries stack traces or request context, and Docker images install dependencies in a build-platform stage.

## [0.5.1](changelog/0.5.x/0.5.1.md) — 2026-09-25 · 🛡️ Security

Post tools hold each response surface to 48,000 bytes, cut only between whole posts; accounts and post authors carry Bluesky verification state; Markdown and raw HTML in Bluesky-authored text are escaped in content[], and each quote ends before the next server line.

## [0.5.0](changelog/0.5.x/0.5.0.md) — 2026-09-25 · ⚠️ Breaking

New bsky_get_post_quotes; bsky.app URLs and @handles accepted wherever an account or post is asked for; new search, author-feed, and follows filters. Malformed cursors and three-letter search languages now fail instead of returning retried 500s or unfiltered results.

## [0.4.0](changelog/0.4.x/0.4.0.md) — 2026-09-25 · ⚠️ Breaking

New bsky_get_feed reads trend and custom feeds; bsky_search_posts now runs on an optional app password and is left out of tools/list without one, since Bluesky refuses keyless search.

## [0.3.2](changelog/0.3.x/0.3.2.md) — 2026-09-20

Adopts mcp-ts-core 0.13.x: structured argument-rejection envelopes, request-cancellation handling, and HTTP-status reclassification; this server now declares sessionMode: 'stateless' in source and corrects its env-var docs and post_not_found description

## [0.3.1](changelog/0.3.x/0.3.1.md) — 2026-08-24 · ⚠️ Breaking

Adopts mcp-ts-core's MCP SDK v2 migration: tool inputs are now strict and the advertised outputSchema declares the error envelope; bsky_get_post_thread's rendered threadgate names each rule's machine value

## [0.3.0](changelog/0.3.x/0.3.0.md) — 2026-07-31 · ⚠️ Breaking

structuredContent drops embed aspectRatio/thumb, never rendered in content[]; content[] gains a quoted post's CID and each label's src/cts; bsky_get_post_thread's post author narrows to four fields

## [0.2.2](changelog/0.2.x/0.2.2.md) — 2026-07-31

Quoted posts carry their own embeds, the parent chain discloses when it's cut short, reply depth no longer breaks markdown rendering, and profiles gain pronouns/website

## [0.2.1](changelog/0.2.x/0.2.1.md) — 2026-07-31 · 🛡️ Security

Bluesky user-generated text renders as markdown blockquotes instead of bare strings; bsky_search_posts reports its hitsTotal cap as a bound, fixes truncation disclosure, and validates language input locally

## [0.2.0](changelog/0.2.x/0.2.0.md) — 2026-07-31 · ⚠️ Breaking

bsky_get_post_thread discloses reply truncation and the author's threadgate, previously invisible; depth's maximum drops from 1000 to 10 and parent_height's from 1000 to 100 — BREAKING for callers passing larger values

## [0.1.7](changelog/0.1.x/0.1.7.md) — 2026-07-31

Embed normalization fixes for recordWithMedia, gallery, and unavailable quoted records; reposts marked in the author feed; trending actors surfaced; thread format() no longer double-renders; a shared post renderer replaces three drifted copies; outbound User-Agent now derives from the package manifest

## [0.1.6](changelog/0.1.x/0.1.6.md) — 2026-07-31

Local validation for blank/malformed tool inputs (#4) — new at-syntax.ts patterns catch bad handles, AT-URIs, and dates before they hit the AppView; framework upgrade to mcp-ts-core ^0.11.0, typescript ^7.0.2, Socket security scanner

## [0.1.5](changelog/0.1.x/0.1.5.md) — 2026-06-20

Framework upgrade to mcp-ts-core ^0.10.9 — plugin-manifest and floating-specifier devcheck guards, image/audio content collector, fresh-scaffold devcheck fixes; @types/node 26; skill and script re-sync

## [0.1.4](changelog/0.1.x/0.1.4.md) — 2026-06-15

Framework upgrade to mcp-ts-core ^0.10.6 — server identity fields, page-truncation disclosure across list tools, AT-URI validation reclassified to ValidationError

## [0.1.3](changelog/0.1.x/0.1.3.md) — 2026-06-06

Empty-result notices in structuredContent, trending link normalization, cursor 403 caveat for unauthenticated search

## [0.1.2](changelog/0.1.x/0.1.2.md) — 2026-06-06

Public hosted endpoint — server.json remotes + README hosted section

## [0.1.1](changelog/0.1.x/0.1.1.md) — 2026-06-05 · 🛡️ Security

Initial public release — 7 tools and 1 resource over the Bluesky/AT Protocol public AppView API; input-length bounds on all free-text fields
