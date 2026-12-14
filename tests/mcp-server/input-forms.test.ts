/**
 * @fileoverview Every actor, post, and feed input takes the forms a caller shares — `@handle`, a
 * bsky.app profile, post, or feed URL — and reaches Bluesky as the value it names. Run through the
 * real service over a faked global `fetch`, so the assertion is on the request that actually leaves:
 * one case per field, plus the error messages and notices, which name the rewritten value.
 * @module tests/mcp-server/input-forms.test
 */

import { z } from '@cyanheads/mcp-ts-core';
import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import {
  createFetchMock,
  createMockContext,
  runToolContract,
} from '@cyanheads/mcp-ts-core/testing';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { bskyProfileResource } from '@/mcp-server/resources/definitions/bsky-profile.resource.js';
import { bskyGetAuthorFeed } from '@/mcp-server/tools/definitions/bsky-get-author-feed.tool.js';
import { bskyGetFeed } from '@/mcp-server/tools/definitions/bsky-get-feed.tool.js';
import { bskyGetFollows } from '@/mcp-server/tools/definitions/bsky-get-follows.tool.js';
import { bskyGetList } from '@/mcp-server/tools/definitions/bsky-get-list.tool.js';
import { bskyGetPostInteractions } from '@/mcp-server/tools/definitions/bsky-get-post-interactions.tool.js';
import { bskyGetPostQuotes } from '@/mcp-server/tools/definitions/bsky-get-post-quotes.tool.js';
import { bskyGetPostThread } from '@/mcp-server/tools/definitions/bsky-get-post-thread.tool.js';
import { bskyGetProfile } from '@/mcp-server/tools/definitions/bsky-get-profile.tool.js';
import { bskyGetTrending } from '@/mcp-server/tools/definitions/bsky-get-trending.tool.js';
import { bskySearchActors } from '@/mcp-server/tools/definitions/bsky-search-actors.tool.js';
import { bskySearchFeeds } from '@/mcp-server/tools/definitions/bsky-search-feeds.tool.js';
import { bskySearchPosts } from '@/mcp-server/tools/definitions/bsky-search-posts.tool.js';
import { initBlueskyService } from '@/services/bluesky/bluesky-service.js';

const DID = 'did:plc:z72i7hdynmk6r22z27h6tvur';
const RKEY = '3l6oveex3ii2l';
const PDS = 'https://pds.example.test';

const http = createFetchMock([], {
  onUnhandled: () => Promise.reject(new Error('unmocked fetch')),
});

beforeEach(() => {
  http.reset();
  http.install();
  initBlueskyService({ identifier: 'operator.bsky.social', appPassword: 'abcd-efgh-ijkl-mnop' });
});

afterEach(() => {
  http.restore();
});

type ErrorEnvelope = { code: number; message: string; data?: { reason?: string } };
const errorOf = (result: { structuredContent?: unknown }) =>
  (result.structuredContent as { error: ErrorEnvelope }).error;
const textOf = (result: { content: Array<{ type: string; text?: string }> }) =>
  result.content.map((b) => b.text ?? '').join('\n');
const structured = (result: { structuredContent?: unknown }) =>
  result.structuredContent as Record<string, unknown>;

/** Exercise representation repair and rejection with raw JSON arguments at the contract boundary. */
const runRawToolContract = runToolContract<Parameters<typeof runToolContract>[0]>;

/** The query parameter `name` on the one request made to `lexicon`. */
function sentParam(lexicon: string, name: string): string | null {
  const calls = http.calls.filter((c) => new URL(c.request.url).pathname === `/xrpc/${lexicon}`);
  expect(calls).toHaveLength(1);
  return new URL(calls[0]?.request.url ?? '').searchParams.get(name);
}

const profileBody = () => Response.json({ did: DID, handle: 'bsky.app' });
const postView = (rkey: string) => ({
  uri: `at://${DID}/app.bsky.feed.post/${rkey}`,
  cid: `bafy${rkey}`,
  author: { did: DID, handle: 'bsky.app' },
  record: { text: `text ${rkey}` },
});
const graphBody = () =>
  Response.json({ follows: [], followers: [], subject: { did: DID, handle: 'bsky.app' } });

describe('input aliases', () => {
  const aliases = [
    [bskyGetProfile, 'handle', 'actor', 'app.bsky.actor.getProfile', 'actor'],
    [bskySearchActors, 'q', 'query', 'app.bsky.actor.searchActors', 'q'],
    [bskySearchFeeds, 'q', 'query', 'app.bsky.unspecced.getPopularFeedGenerators', 'query'],
    [bskySearchPosts, 'q', 'query', 'app.bsky.feed.searchPosts', 'q'],
  ] as const;

  it.each(aliases)('%s advertises only the canonical key', (tool, alias, key) => {
    const { properties } = z.toJSONSchema(tool.input);
    expect(properties).toHaveProperty(key);
    expect(properties).not.toHaveProperty(alias);
  });

  it('rejects an ambiguous handle on post search before login', async () => {
    const result = await runRawToolContract(bskySearchPosts, { query: 'sky', handle: 'bsky.app' });
    expect(errorOf(result).data?.reason).toBe('invalid_arguments');
    expect(textOf(result)).toContain('handle');
    expect(http.calls).toHaveLength(0);
  });

  it.each(aliases)(
    '%s sends the same request for either key',
    async (tool, alias, key, endpoint, param) => {
      http.route(
        {
          method: 'POST',
          match: 'https://bsky.social/xrpc/com.atproto.server.createSession',
          respond: () =>
            Response.json({ accessJwt: 'a', refreshJwt: 'r', did: DID, handle: 'bsky.app' }),
        },
        {
          match: (req) => new URL(req.url).pathname === `/xrpc/${endpoint}`,
          respond: () =>
            tool === bskyGetProfile
              ? profileBody()
              : Response.json({ actors: [], posts: [], feeds: [], cursor: 'next' }),
        },
      );
      const value = key === 'actor' ? '@bsky.app' : 'science';
      const result = await runRawToolContract(tool, { [alias]: value });
      expect(result.isError).toBeFalsy();
      expect(sentParam(endpoint, param)).toBe(key === 'actor' ? 'bsky.app' : 'science');
      expect(structured(result)).toMatchObject(key === 'actor' ? { did: DID } : { cursor: 'next' });
      expect(textOf(result)).toContain(key === 'actor' ? DID : 'next');
      const canonical = await runRawToolContract(tool, { [key]: value });
      expect(result.content).toEqual(canonical.content);
      expect(result.structuredContent).toEqual(canonical.structuredContent);
    },
  );

  it.each(aliases)('%s rejects competing keys with a hint', async (tool, alias, key) => {
    const result = await runRawToolContract(tool, { [alias]: 'bsky.app', [key]: 'pfrazee.com' });
    expect(errorOf(result).data?.reason).toBe('invalid_arguments');
    expect(textOf(result)).toContain(`${alias} is an alias of ${key}`);
    expect(http.calls).toHaveLength(0);
  });

  it('checks the feed search mode after alias resolution', async () => {
    const result = await runRawToolContract(bskySearchFeeds, { q: 'science', actor: 'bsky.app' });
    expect(errorOf(result).data?.reason).toBe('invalid_mode');
    expect(textOf(result)).toContain('invalid_mode');
    expect(http.calls).toHaveLength(0);
  });
});

const ACTOR_FORMS = [
  ['a bare handle', 'bsky.app', 'bsky.app'],
  ['a DID', DID, DID],
  ['@handle', '@bsky.app', 'bsky.app'],
  ['a profile URL', 'https://bsky.app/profile/bsky.app', 'bsky.app'],
  ['a profile URL with a trailing slash', 'https://bsky.app/profile/bsky.app/', 'bsky.app'],
  ['a profile URL with a query', 'https://bsky.app/profile/bsky.app?ref=share', 'bsky.app'],
  ['a profile URL with a DID', `https://bsky.app/profile/${DID}#x`, DID],
  ['a profile link without a scheme', 'bsky.app/profile/bsky.app/?ref=share#x', 'bsky.app'],
] as const;

describe('actor fields', () => {
  it.each(ACTOR_FORMS)('bsky_get_profile reads %s as %s', async (_label, actor, sent) => {
    http.route({ match: /app\.bsky\.actor\.getProfile/, respond: profileBody });
    const result = await runToolContract(bskyGetProfile, { actor });
    expect(result.isError).toBeFalsy();
    expect(sentParam('app.bsky.actor.getProfile', 'actor')).toBe(sent);
  });

  it.each(ACTOR_FORMS)('bsky_get_author_feed reads %s', async (_label, actor, sent) => {
    http.route({
      match: /app\.bsky\.feed\.getAuthorFeed/,
      respond: () => Response.json({ feed: [] }),
    });
    const result = await runToolContract(bskyGetAuthorFeed, { actor });
    expect(sentParam('app.bsky.feed.getAuthorFeed', 'actor')).toBe(sent);
    expect(structured(result).notice).toContain(`"${sent}"`);
    expect(structured(result).notice).not.toContain('@bsky.app');
  });

  it.each(ACTOR_FORMS)('bsky_get_follows reads %s', async (_label, actor, sent) => {
    http.route({ match: /app\.bsky\.graph\.getFollows/, respond: graphBody });
    const result = await runToolContract(bskyGetFollows, { actor, direction: 'following' });
    expect(sentParam('app.bsky.graph.getFollows', 'actor')).toBe(sent);
    expect(structured(result).notice).toContain(`"${sent}"`);
  });

  it.each(ACTOR_FORMS)('bsky_search_posts author_handle reads %s', async (_label, actor, sent) => {
    http.route(
      {
        method: 'POST',
        match: 'https://bsky.social/xrpc/com.atproto.server.createSession',
        respond: () =>
          Response.json({
            accessJwt: 'a',
            refreshJwt: 'r',
            did: 'did:plc:operator',
            handle: 'operator.bsky.social',
            didDoc: {
              service: [
                { id: '#atproto_pds', type: 'AtprotoPersonalDataServer', serviceEndpoint: PDS },
              ],
            },
          }),
      },
      {
        match: /app\.bsky\.feed\.searchPosts/,
        respond: () => Response.json({ posts: [], hitsTotal: 0 }),
      },
    );
    await runToolContract(bskySearchPosts, {
      query: 'x',
      author_handle: actor,
      mentions: 'bsky.app/profile/pfrazee.com',
    });
    expect(sentParam('app.bsky.feed.searchPosts', 'author')).toBe(sent);
    expect(sentParam('app.bsky.feed.searchPosts', 'mentions')).toBe('pfrazee.com');
  });

  it('keeps the exact-link search filter absolute', async () => {
    const result = await runToolContract(bskySearchPosts, {
      query: 'x',
      url: 'bsky.app/profile/bsky.app',
    });
    expect(errorOf(result).code).toBe(JsonRpcErrorCode.InvalidParams);
    expect(http.calls).toHaveLength(0);
  });

  it.each(['@bsky.app', DID, 'did:web:a%3Ab', 'did:web:a%zz'])(
    'preserves the literal resource parameter %s',
    (actor) => {
      expect(bskyProfileResource.params?.parse({ actor })).toEqual({ actor });
    },
  );

  it.each([
    ['@bsky.app', 'bsky.app'],
    [encodeURIComponent('https://bsky.app/profile/bsky.app/?ref=x#top'), 'bsky.app'],
    [encodeURIComponent('bsky.app/profile/bsky.app/?ref=x#top'), 'bsky.app'],
    [encodeURIComponent('bsky.app/profile/did:web:a%3Ab'), 'did:web:a%3Ab'],
  ])('bsky://profile/{actor} reads %s once', async (actor, sent) => {
    http.route({ match: /app\.bsky\.actor\.getProfile/, respond: profileBody });
    const params = bskyProfileResource.params!.parse({ actor });
    const ctx = createMockContext({ errors: bskyProfileResource.errors });
    await expect(bskyProfileResource.handler(params, ctx)).resolves.toMatchObject({
      did: DID,
    });
    expect(sentParam('app.bsky.actor.getProfile', 'actor')).toBe(sent);
  });

  it.each([
    encodeURIComponent(encodeURIComponent('bsky.app/profile/bsky.app')),
    encodeURIComponent('bsky.app/profile/bsky.app/post/key'),
    encodeURIComponent('www.bsky.app/profile/bsky.app'),
    'bsky.app%2Fprofile%2Fbsky.app%ZZ',
  ])('refuses invalid encoded resource parameter %s', (actor) => {
    expect(() => bskyProfileResource.params?.parse({ actor })).toThrow('Must be a handle');
  });

  it.each(['https://', ''])('actor_not_found names the handle (%s)', async (scheme) => {
    http.route({
      match: /app\.bsky\.actor\.getProfile/,
      respond: () =>
        Response.json({ error: 'InvalidRequest', message: 'Profile not found' }, { status: 400 }),
    });
    const result = await runToolContract(bskyGetProfile, {
      actor: `${scheme}bsky.app/profile/ghost.bsky.social/`,
    });
    expect(errorOf(result).data?.reason).toBe('actor_not_found');
    expect(errorOf(result).message).toBe('Actor not found: "ghost.bsky.social"');
    expect(textOf(result)).toContain('ghost.bsky.social');
  });

  it.each([
    ['a post URL', `https://bsky.app/profile/bsky.app/post/${RKEY}`],
    ['@ before a URL', '@https://bsky.app/profile/bsky.app'],
    ['a www host', 'https://www.bsky.app/profile/bsky.app'],
    ['a www host without a scheme', 'www.bsky.app/profile/bsky.app'],
    ['a protocol-relative link', '//bsky.app/profile/bsky.app'],
    ['@ before a host and path', '@bsky.app/profile/bsky.app'],
    ['a post link without a scheme', `bsky.app/profile/bsky.app/post/${RKEY}`],
  ])('rejects %s before any request', async (_label, actor) => {
    const result = await runToolContract(bskyGetProfile, { actor });
    expect(errorOf(result).code).toBe(JsonRpcErrorCode.InvalidParams);
    expect(textOf(result)).toContain('Must be a handle');
    expect(http.calls).toHaveLength(0);
  });
});

describe('missing entities in Bluesky responses', () => {
  const actor = 'ghost.bsky.social';
  const uri = `at://${DID}/app.bsky.feed.post/${RKEY}`;
  const unavailable = { error: 'InvalidRequest', message: `Actor not found: ${actor}` };
  const cases = [
    [
      'getFollowers',
      bskyGetFollows,
      { actor, direction: 'followers' },
      unavailable,
      'actor_not_found',
    ],
    [
      'getFollows',
      bskyGetFollows,
      { actor, direction: 'following' },
      unavailable,
      'actor_not_found',
    ],
    [
      'getAuthorFeed',
      bskyGetAuthorFeed,
      { actor },
      { error: 'InvalidRequest', message: 'Profile not found' },
      'actor_not_found',
    ],
    [
      'getPostThread',
      bskyGetPostThread,
      { uri },
      { error: 'NotFound', message: `Post not found: ${uri}` },
      'post_not_found',
    ],
  ] as const;

  it.each(cases)(
    'recognizes the missing entity from %s',
    async (_method, tool, args, envelope, reason) => {
      http.route({ match: /app\.bsky\./, respond: () => Response.json(envelope, { status: 400 }) });
      const result = await runRawToolContract(tool, args);
      expect(errorOf(result).data?.reason).toBe(reason);
      expect(textOf(result)).toContain(reason);
    },
  );

  it.each(cases)(
    'keeps unrelated errors from %s',
    async (_method, tool, args, _envelope, reason) => {
      http.route({
        match: /app\.bsky\./,
        respond: () =>
          Response.json(
            { error: 'Unknown', message: 'Invalid handle. Not Found' },
            { status: 400 },
          ),
      });
      const result = await runRawToolContract(tool, args);
      expect(errorOf(result).code).toBe(JsonRpcErrorCode.InvalidParams);
      expect(errorOf(result).data?.reason).toBeUndefined();
      expect(textOf(result)).not.toContain(reason);
    },
  );
});

describe('bsky_get_post_thread uri', () => {
  const thread = () =>
    Response.json({ thread: { $type: 'app.bsky.feed.defs#threadViewPost', post: postView(RKEY) } });

  it.each([
    ['a handle-authority AT-URI, unchanged', `at://bsky.app/app.bsky.feed.post/${RKEY}`],
    ['a post URL', `https://bsky.app/profile/bsky.app/post/${RKEY}`],
    ['a post link without a scheme', `bsky.app/profile/bsky.app/post/${RKEY}`],
    ['a post URL with a trailing slash', `https://bsky.app/profile/bsky.app/post/${RKEY}/`],
    [
      'a post URL with a query and fragment',
      `https://bsky.app/profile/bsky.app/post/${RKEY}?a=1#b`,
    ],
  ])('sends %s as the handle-authority AT-URI', async (_label, uri) => {
    http.route({ match: /app\.bsky\.feed\.getPostThread/, respond: thread });
    const result = await runToolContract(bskyGetPostThread, { uri });
    expect(result.isError).toBeFalsy();
    expect(sentParam('app.bsky.feed.getPostThread', 'uri')).toBe(
      `at://bsky.app/app.bsky.feed.post/${RKEY}`,
    );
  });

  it.each(['https://', ''])('post_not_found names the rewritten AT-URI (%s)', async (scheme) => {
    http.route({
      match: /app\.bsky\.feed\.getPostThread/,
      respond: () =>
        Response.json({ error: 'NotFound', message: 'Post not found' }, { status: 400 }),
    });
    const result = await runToolContract(bskyGetPostThread, {
      uri: `${scheme}bsky.app/profile/bsky.app/post/3zzzzzzzzzzzz?x=1`,
    });
    expect(errorOf(result).data?.reason).toBe('post_not_found');
    expect(errorOf(result).message).toBe(
      'Post not found: "at://bsky.app/app.bsky.feed.post/3zzzzzzzzzzzz"',
    );
  });

  it.each([
    ['a feed URL', 'https://bsky.app/profile/bsky.app/feed/whats-hot'],
    ['a profile URL', 'https://bsky.app/profile/bsky.app'],
    ['a list page', 'https://bsky.app/profile/bsky.app/lists/3lc4'],
    ['a quotes page', `https://bsky.app/profile/bsky.app/post/${RKEY}/quotes`],
    ['@handle', '@bsky.app'],
  ])('rejects %s with the field message before any request', async (_label, uri) => {
    const result = await runToolContract(bskyGetPostThread, { uri });
    expect(errorOf(result).code).toBe(JsonRpcErrorCode.InvalidParams);
    expect(textOf(result)).toContain('bsky.app post URL');
    expect(http.calls).toHaveLength(0);
  });
});

describe('bsky_get_post_quotes uri', () => {
  it.each(['https://', ''])('resolves a shared post handle (%s)', async (scheme) => {
    http.route(
      {
        match: /com\.atproto\.identity\.resolveHandle\?handle=bsky\.app$/,
        respond: () => Response.json({ did: DID }),
      },
      {
        match: /app\.bsky\.feed\.getQuotes/,
        respond: () => Response.json({ posts: [postView('q')] }),
      },
    );
    const result = await runToolContract(bskyGetPostQuotes, {
      uri: `${scheme}bsky.app/profile/bsky.app/post/${RKEY}/?ref=x`,
    });
    expect(result.isError).toBeFalsy();
    expect(sentParam('app.bsky.feed.getQuotes', 'uri')).toBe(
      `at://${DID}/app.bsky.feed.post/${RKEY}`,
    );
  });
});

describe('bsky_get_post_interactions uri', () => {
  it.each([
    ['likes', 'https://'],
    ['reposts', 'https://'],
    ['likes', ''],
    ['reposts', ''],
  ] as const)('resolves shared post URLs for %s (%s)', async (kind, scheme) => {
    http.route(
      {
        match: `https://api.bsky.app/xrpc/com.atproto.identity.resolveHandle?handle=bsky.app`,
        respond: () => Response.json({ did: DID }),
      },
      {
        match: (request) => {
          const url = new URL(request.url);
          return (
            url.origin === 'https://api.bsky.app' &&
            url.pathname ===
              `/xrpc/app.bsky.feed.${kind === 'likes' ? 'getLikes' : 'getRepostedBy'}`
          );
        },
        respond: () =>
          Response.json(
            kind === 'likes'
              ? {
                  likes: [
                    { actor: { did: DID, handle: 'bsky.app' }, createdAt: '2026-01-01T00:00:00Z' },
                  ],
                }
              : { repostedBy: [{ did: DID, handle: 'bsky.app' }] },
          ),
      },
    );
    const result = await runToolContract(bskyGetPostInteractions, {
      uri: `${scheme}bsky.app/profile/bsky.app/post/${RKEY}/?ref=x#part`,
      kind,
    });
    expect(result.isError).toBeFalsy();
    expect(
      sentParam(`app.bsky.feed.${kind === 'likes' ? 'getLikes' : 'getRepostedBy'}`, 'uri'),
    ).toBe(`at://${DID}/app.bsky.feed.post/${RKEY}`);
  });
});

describe('bsky_get_feed URL tail', () => {
  it.each([
    ['a trailing slash', 'https://bsky.app/profile/bsky.app/feed/whats-hot/'],
    ['a query', 'https://bsky.app/profile/bsky.app/feed/whats-hot?ref=x'],
    ['a fragment', 'https://bsky.app/profile/bsky.app/feed/whats-hot#top'],
    ['a query without a scheme', 'bsky.app/profile/bsky.app/feed/whats-hot?ref=x'],
  ])('drops %s', async (_label, feed) => {
    http.route(
      {
        match: /com\.atproto\.identity\.resolveHandle\?handle=bsky\.app$/,
        respond: () => Response.json({ did: DID }),
      },
      { match: /app\.bsky\.feed\.getFeed/, respond: () => Response.json({ feed: [] }) },
    );
    const result = await runToolContract(bskyGetFeed, { feed });
    expect(result.isError).toBeFalsy();
    expect(sentParam('app.bsky.feed.getFeed', 'feed')).toBe(
      `at://${DID}/app.bsky.feed.generator/whats-hot`,
    );
  });
});

describe.each(['https://', ''])('shared feed and collection links (%s)', (scheme) => {
  it('reports the generator URI on failure to resolve its owner', async () => {
    http.route({
      match: /com\.atproto\.identity\.resolveHandle/,
      respond: () =>
        Response.json(
          { error: 'InvalidRequest', message: 'Unable to resolve handle' },
          { status: 400 },
        ),
    });
    const result = await runToolContract(bskyGetFeed, {
      feed: `${scheme}bsky.app/profile/ghost.bsky.social/feed/news?ref=share`,
    });
    const uri = 'at://ghost.bsky.social/app.bsky.feed.generator/news';
    expect(errorOf(result).data).toMatchObject({
      reason: 'feed_not_found',
      feed: uri,
      recovery: { hint: expect.stringContaining('bsky_get_trending') },
    });
    expect(textOf(result)).toContain('bsky_get_trending');
    expect(textOf(result)).toContain(uri);
    expect(textOf(result)).toContain('feed_not_found');
    expect(http.calls).toHaveLength(1);
  });

  it('uses the account in discovery and its empty-page notice', async () => {
    http.route({
      match: /app\.bsky\.graph\.getLists/,
      respond: () => Response.json({ lists: [] }),
    });
    const result = await runToolContract(bskyGetList, {
      actor: `${scheme}bsky.app/profile/bsky.app/`,
      kind: 'lists',
    });
    expect(sentParam('app.bsky.graph.getLists', 'actor')).toBe('bsky.app');
    expect(structured(result).notice).toContain('"bsky.app"');
    expect(textOf(result)).toContain(String(structured(result).notice));
  });

  it('uses the list URI to read its feed', async () => {
    http.route({
      match: /app\.bsky\.feed\.getListFeed/,
      respond: () => Response.json({ feed: [] }),
    });
    const result = await runToolContract(bskyGetFeed, {
      feed: `${scheme}bsky.app/profile/${DID}/lists/news#top`,
      cursor: 'end',
    });
    expect(sentParam('app.bsky.feed.getListFeed', 'list')).toBe(
      `at://${DID}/app.bsky.graph.list/news`,
    );
    expect(structured(result).notice).toBe('No more posts in this feed traversal.');
    expect(textOf(result)).toContain(String(structured(result).notice));
  });

  it.each(['list', 'pack'])('reads members of a %s', async (kind) => {
    const creator = { did: DID, handle: 'bsky.app' };
    const list = {
      uri: `at://${DID}/app.bsky.graph.list/news`,
      creator,
      name: 'News',
      purpose: 'app.bsky.graph.defs#curatelist',
    };
    const starterPack = {
      uri: `at://${DID}/app.bsky.graph.starterpack/key`,
      creator,
      record: { name: 'Starter', list: list.uri },
    };
    http.route(
      { match: /app\.bsky\.graph\.getStarterPack/, respond: () => Response.json({ starterPack }) },
      { match: /app\.bsky\.graph\.getList/, respond: () => Response.json({ list, items: [] }) },
    );
    const path = kind === 'pack' ? `starter-pack/${DID}/key` : `profile/${DID}/lists/news`;
    const result = await runToolContract(bskyGetList, { list: `${scheme}bsky.app/${path}/?ref=x` });
    if (kind === 'pack')
      expect(sentParam('app.bsky.graph.getStarterPack', 'starterPack')).toBe(starterPack.uri);
    expect(sentParam('app.bsky.graph.getList', 'list')).toBe(list.uri);
    expect(structured(result)).toMatchObject({ list, members: [] });
    expect(textOf(result)).toContain(list.uri);
  });
});

const READ_LISTS = [
  { tool: bskyGetAuthorFeed, input: { actor: DID }, endpoint: 'app.bsky.feed.getAuthorFeed' },
  {
    tool: bskyGetFeed,
    input: { feed: `at://${DID}/app.bsky.feed.generator/whats-hot` },
    endpoint: 'app.bsky.feed.getFeed',
  },
  {
    tool: bskyGetFollows,
    input: { actor: DID, direction: 'following' },
    endpoint: 'app.bsky.graph.getFollows',
  },
  { tool: bskySearchActors, input: { query: 'bluesky' }, endpoint: 'app.bsky.actor.searchActors' },
  {
    tool: bskySearchFeeds,
    input: { query: 'science' },
    endpoint: 'app.bsky.unspecced.getPopularFeedGenerators',
  },
  {
    tool: bskySearchFeeds,
    input: { actor: 'bsky.app' },
    endpoint: 'app.bsky.feed.getActorFeeds',
  },
] as const;

describe.each(READ_LISTS)('$endpoint read limits', ({ tool, input, endpoint }) => {
  function route(cursor?: string, populated = false) {
    http.route({
      match: /^https:\/\/api\.bsky\.app\/xrpc\//,
      respond: () =>
        Response.json({
          feed: populated ? [{ post: postView('last') }] : [],
          actors: populated ? [{ did: DID, handle: 'bsky.app' }] : [],
          feeds: populated
            ? [
                {
                  uri: `at://${DID}/app.bsky.feed.generator/science`,
                  displayName: 'Science',
                  creator: { did: DID, handle: 'bsky.app' },
                },
              ]
            : [],
          follows: populated ? [{ did: DID, handle: 'bsky.app' }] : [],
          subject: { did: DID, handle: 'bsky.app' },
          ...(cursor ? { cursor } : {}),
        }),
    });
  }

  it.each([100, '100'])('preserves the cap and numeric-string representation %s', async (limit) => {
    route();
    const result = await runRawToolContract(tool, { ...input, limit });
    expect(result.isError).toBeFalsy();
    expect(sentParam(endpoint, 'limit')).toBe('100');
    expect(structured(result).notice).not.toContain('requested;');
  });

  it.each([150, '150'])(
    'clamps %s before the service and composes continuation guidance on both surfaces',
    async (limit) => {
      route('next');
      const result = await runRawToolContract(tool, { ...input, limit });
      expect(result.isError).toBeFalsy();
      expect(sentParam(endpoint, 'limit')).toBe('100');
      expect(structured(result)).toMatchObject({ cursor: 'next', truncated: true, cap: 100 });
      const notice = String(structured(result).notice);
      expect(notice).toContain('limit 150 requested; 100 applied.');
      expect(notice).toContain('cursor');
      expect(textOf(result)).toContain(notice);
      expect(textOf(result)).toContain('next');
    },
  );

  it('composes an empty continuation notice after clamping', async () => {
    route();
    const result = await runToolContract(tool, { ...input, limit: 101, cursor: 'past-the-end' });
    expect(result.isError).toBeFalsy();
    expect(sentParam(endpoint, 'limit')).toBe('100');
    expect(structured(result).notice).toContain('limit 101 requested; 100 applied.');
    expect(textOf(result)).toContain(String(structured(result).notice));
    expect(structured(result).cursor).toBeUndefined();
    if (tool === bskyGetFeed)
      expect(structured(result).notice).toContain('No more posts in this feed traversal.');
  });

  it('keeps the clamp notice alone on a nonempty terminal page', async () => {
    route(undefined, true);
    const result = await runToolContract(tool, { ...input, limit: 150, cursor: 'last-page' });
    expect(result.isError).toBeFalsy();
    expect(structured(result).notice).toBe('limit 150 requested; 100 applied.');
    expect(structured(result).totalReturned).toBe(1);
    expect(structured(result).cursor).toBeUndefined();
    expect(structured(result).truncated).toBeUndefined();
    expect(textOf(result)).toContain('limit 150 requested; 100 applied.');
  });

  it.each([0, -1, 1.5, '-1', '1.5', 'no'])(
    'rejects invalid limit %s after representation repair',
    async (limit) => {
      const result = await runRawToolContract(tool, { ...input, limit });
      expect(result.isError).toBe(true);
      expect(errorOf(result)).toMatchObject({
        code: JsonRpcErrorCode.InvalidParams,
        data: { reason: 'invalid_arguments' },
      });
      expect(textOf(result)).toContain('invalid_arguments');
      expect(http.calls).toHaveLength(0);
    },
  );
});

const REMAINING_READS = [
  {
    tool: bskyGetPostQuotes,
    input: { uri: `at://${DID}/app.bsky.feed.post/${RKEY}` },
    endpoint: 'app.bsky.feed.getQuotes',
    field: 'limit',
    parameter: 'limit',
    cap: 100,
  },
  {
    tool: bskySearchPosts,
    input: { query: 'x' },
    endpoint: 'app.bsky.feed.searchPosts',
    field: 'limit',
    parameter: 'limit',
    cap: 100,
  },
  {
    tool: bskyGetTrending,
    input: {},
    endpoint: 'app.bsky.unspecced.getTrends',
    field: 'limit',
    parameter: 'limit',
    cap: 25,
  },
  {
    tool: bskyGetPostThread,
    input: { uri: `at://${DID}/app.bsky.feed.post/${RKEY}` },
    endpoint: 'app.bsky.feed.getPostThread',
    field: 'depth',
    parameter: 'depth',
    cap: 10,
  },
  {
    tool: bskyGetPostThread,
    input: { uri: `at://${DID}/app.bsky.feed.post/${RKEY}` },
    endpoint: 'app.bsky.feed.getPostThread',
    field: 'parent_height',
    parameter: 'parentHeight',
    cap: 100,
  },
] as const;

describe.each(REMAINING_READS)(
  '$endpoint $field remaining read policy',
  ({ tool, input, endpoint, field, parameter, cap }) => {
    function route() {
      http.route(
        {
          method: 'POST',
          match: 'https://bsky.social/xrpc/com.atproto.server.createSession',
          respond: () =>
            Response.json({ accessJwt: 'a', refreshJwt: 'r', did: DID, handle: 'bsky.app' }),
        },
        {
          match: /\/xrpc\/app\.bsky\./,
          respond: () =>
            Response.json({
              posts: [postView('quote')],
              hitsTotal: 1,
              trends: [],
              thread: { $type: 'app.bsky.feed.defs#threadViewPost', post: postView(RKEY) },
            }),
        },
      );
    }

    it.each([false, true])('preserves cap representation (string %s)', async (asString) => {
      route();
      const result = await runRawToolContract(tool, {
        ...input,
        [field]: asString ? String(cap) : cap,
      });
      expect(result.isError).toBeFalsy();
      expect(sentParam(endpoint, parameter)).toBe(String(cap));
      expect(String(structured(result).notice)).not.toContain('requested;');
    });

    it.each([false, true])(
      'clamps before upstream work and discloses both surfaces (string %s)',
      async (asString) => {
        route();
        const requested = cap + 50;
        const result = await runRawToolContract(tool, {
          ...input,
          [field]: asString ? String(requested) : requested,
        });
        expect(result.isError).toBeFalsy();
        expect(sentParam(endpoint, parameter)).toBe(String(cap));
        const notice = `${field} ${requested} requested; ${cap} applied.`;
        expect(structured(result).notice).toContain(notice);
        expect(textOf(result)).toContain(notice);
      },
    );

    it.each([-1, 1.5, '-1', '1.5', 'no'])(
      'rejects invalid %s without upstream work',
      async (value) => {
        const result = await runRawToolContract(tool, { ...input, [field]: value });
        expect(errorOf(result)).toMatchObject({
          code: JsonRpcErrorCode.InvalidParams,
          data: { reason: 'invalid_arguments' },
        });
        expect(http.calls).toHaveLength(0);
      },
    );
  },
);

describe('strict read-limit policy', () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.resetModules();
  });

  it('restores advertised maxima and numeric-string repair for the remaining fields', async () => {
    vi.stubEnv('BLUESKY_CLAMP_READ_LIMITS', 'false');
    vi.stubEnv('BLUESKY_IDENTIFIER', 'half-configured.bsky.social');
    vi.stubEnv('BLUESKY_APP_PASSWORD', undefined);
    vi.resetModules();
    const [
      { bskyGetPostQuotes: quotes },
      { bskySearchPosts: search },
      { bskyGetTrending: trending },
      { bskyGetPostThread: thread },
      service,
    ] = await Promise.all([
      import('@/mcp-server/tools/definitions/bsky-get-post-quotes.tool.js'),
      import('@/mcp-server/tools/definitions/bsky-search-posts.tool.js'),
      import('@/mcp-server/tools/definitions/bsky-get-trending.tool.js'),
      import('@/mcp-server/tools/definitions/bsky-get-post-thread.tool.js'),
      import('@/services/bluesky/bluesky-service.js'),
    ]);
    service.initBlueskyService({
      identifier: 'operator.bsky.social',
      appPassword: 'abcd-efgh-ijkl-mnop',
    });
    const tools = [quotes, search, trending, thread, thread];
    for (const [index, item] of REMAINING_READS.entries()) {
      const strictTool = tools[index];
      expect(strictTool).toBeDefined();
      if (!strictTool) throw new Error('Missing strict tool');
      const schema = z.toJSONSchema(strictTool.input);
      expect(schema.properties?.[item.field]).toMatchObject({
        maximum: item.cap,
        minimum: item.field === 'limit' ? 1 : 0,
      });
      const result = await runRawToolContract(strictTool, {
        ...item.input,
        [item.field]: String(item.cap + 1),
      });
      expect(errorOf(result).data?.reason).toBe('invalid_arguments');
      expect(http.calls).toHaveLength(0);
      http.route(
        {
          method: 'POST',
          match: 'https://bsky.social/xrpc/com.atproto.server.createSession',
          respond: () =>
            Response.json({ accessJwt: 'a', refreshJwt: 'r', did: DID, handle: 'bsky.app' }),
        },
        {
          match: /\/xrpc\/app\.bsky\./,
          respond: () =>
            Response.json({
              posts: [postView('quote')],
              trends: [],
              thread: { $type: 'app.bsky.feed.defs#threadViewPost', post: postView(RKEY) },
            }),
        },
      );
      const valid = await runRawToolContract(strictTool, {
        ...item.input,
        [item.field]: String(item.cap),
      });
      expect(valid.isError).toBeFalsy();
      expect(sentParam(item.endpoint, item.parameter)).toBe(String(item.cap));
      http.reset();
    }
  });

  it('restores each rejecting schema, advertised maximum, and in-range string repair without parsing credentials at import', async () => {
    vi.stubEnv('BLUESKY_CLAMP_READ_LIMITS', 'false');
    vi.stubEnv('BLUESKY_IDENTIFIER', 'half-configured.bsky.social');
    vi.stubEnv('BLUESKY_APP_PASSWORD', undefined);
    vi.resetModules();
    const [
      { bskyGetAuthorFeed: author },
      { bskyGetFeed: feed },
      { bskyGetFollows: graph },
      { bskySearchActors: actors },
      { bskySearchFeeds: catalog },
      service,
    ] = await Promise.all([
      import('@/mcp-server/tools/definitions/bsky-get-author-feed.tool.js'),
      import('@/mcp-server/tools/definitions/bsky-get-feed.tool.js'),
      import('@/mcp-server/tools/definitions/bsky-get-follows.tool.js'),
      import('@/mcp-server/tools/definitions/bsky-search-actors.tool.js'),
      import('@/mcp-server/tools/definitions/bsky-search-feeds.tool.js'),
      import('@/services/bluesky/bluesky-service.js'),
    ]);
    service.initBlueskyService();
    const strictTools = [author, feed, graph, actors, catalog, catalog];
    for (const [i, strictTool] of strictTools.entries()) {
      const item = READ_LISTS[i];
      expect(item).toBeDefined();
      const args = item?.input ?? {};
      const json = z.toJSONSchema(strictTool.input);
      expect(json.properties?.limit).toMatchObject({ maximum: 100, minimum: 1, default: 25 });
      for (const limit of [101, '101']) {
        const result = await runRawToolContract(strictTool, { ...args, limit });
        expect(result.isError).toBe(true);
        expect(errorOf(result)).toMatchObject({
          code: JsonRpcErrorCode.InvalidParams,
          data: { reason: 'invalid_arguments' },
        });
        expect(textOf(result)).toContain('invalid_arguments');
      }
      http.route({
        match: /^https:\/\/api\.bsky\.app\/xrpc\//,
        respond: () =>
          Response.json({
            feed: [],
            actors: [],
            feeds: [],
            follows: [],
            subject: { did: DID, handle: 'bsky.app' },
          }),
      });
      const result = await runRawToolContract(strictTool, { ...args, limit: '100' });
      expect(result.isError).toBeFalsy();
      expect(structured(result).notice).not.toContain('requested;');
      http.reset();
    }
  });
});

describe('bsky_search_feeds actor', () => {
  it.each(ACTOR_FORMS)('reads %s as %s', async (_label, actor, sent) => {
    http.route({
      match: /app\.bsky\.feed\.getActorFeeds/,
      respond: () => Response.json({ feeds: [], cursor: 'next' }),
    });
    const result = await runToolContract(bskySearchFeeds, { actor });
    expect(result.isError).toBeFalsy();
    expect(sentParam('app.bsky.feed.getActorFeeds', 'actor')).toBe(sent);
    expect(structured(result).notice).toContain(`"${sent}"`);
    expect(structured(result).notice).not.toContain('@bsky.app');
    expect(textOf(result)).toContain(String(structured(result).notice));
  });
});
