/** @fileoverview Detailed profiles through the service, tool contract and resource. */
import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import {
  createFetchMock,
  createMockContext,
  runToolContract,
} from '@cyanheads/mcp-ts-core/testing';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { bskyProfileResource } from '@/mcp-server/resources/definitions/bsky-profile.resource.js';
import { bskyGetProfile } from '@/mcp-server/tools/definitions/bsky-get-profile.tool.js';
import { bskyGetProfiles } from '@/mcp-server/tools/definitions/bsky-get-profiles.tool.js';
import { getBlueskyService, initBlueskyService } from '@/services/bluesky/bluesky-service.js';
import { textOf } from './budget-fixtures.js';

const http = createFetchMock([], {
  onUnhandled: () => Promise.reject(new Error('unmocked fetch')),
});
const actor = 'test.example';
const profile = { did: 'did:plc:test', handle: actor };
const resource = () =>
  bskyProfileResource.handler({ actor }, createMockContext({ errors: bskyProfileResource.errors }));
beforeEach(() => {
  http.reset();
  http.install();
  initBlueskyService();
});
afterEach(() => {
  vi.useRealTimers();
  http.restore();
});

describe('single profile', () => {
  it.each([
    { displayName: null, verification: null, labels: null, pinnedPost: null },
    { description: null, avatar: null, pronouns: null, website: null },
    { createdAt: null, indexedAt: null, pinnedPost: {} },
    { followersCount: 'unknown', followsCount: null, postsCount: null, labels: {} },
  ])('keeps a sparse single lookup readable with %j', async (sparse) => {
    http.route({
      match: /\.getProfile\?/,
      respond: () => Response.json({ ...profile, ...sparse }),
    });
    const result = await runToolContract(bskyGetProfile, { actor });
    expect(result.structuredContent).toEqual(profile);
    expect(textOf(result)).toBe(
      '## test.example\n**Handle:** @test.example | **DID:** `did:plc:test`',
    );
    expect(await resource()).toEqual(profile);
  });

  it('refuses a profile without a DID on both paths', async () => {
    http.route({ match: /\.getProfile\?/, respond: () => Response.json({ handle: actor }) });
    const result = await runToolContract(bskyGetProfile, { actor });
    expect(result.structuredContent).toMatchObject({
      error: { code: JsonRpcErrorCode.ServiceUnavailable },
    });
    expect(textOf(result)).toContain('app.bsky.actor.getProfile');
    await expect(resource()).rejects.toMatchObject({ code: JsonRpcErrorCode.ServiceUnavailable });
  });

  it('keeps the sparse profile rendering including explicit zero and false', async () => {
    const body = { ...profile, postsCount: 0, associated: { labeler: false } };
    http.route({ match: /\.getProfile\?/, respond: () => Response.json(body) });
    const result = await runToolContract(bskyGetProfile, { actor });
    expect(result.structuredContent).toEqual(body);
    expect(await resource()).toEqual(body);
    expect(textOf(result)).toBe(
      '## test.example\n**Handle:** @test.example | **DID:** `did:plc:test`\n\n0 posts\n**Associated:** labeler: false',
    );
  });

  it('preserves the missing actor diagnosis and recovery', async () => {
    http.route({
      match: /\.getProfile\?/,
      respond: () =>
        Response.json({ error: 'InvalidRequest', message: 'Profile not found' }, { status: 400 }),
    });
    const result = await runToolContract(bskyGetProfile, { actor });
    const missing = {
      code: JsonRpcErrorCode.NotFound,
      message: 'Actor not found: "test.example"',
      data: { reason: 'actor_not_found' },
    };
    expect(result.structuredContent).toMatchObject({ error: missing });
    expect(textOf(result)).toContain(
      'Verify the handle spelling or use bsky_search_actors to find the correct handle.',
    );
    await expect(resource()).rejects.toMatchObject(missing);
  });

  it.each([
    ['AccountTakedown', 'Account has been suspended', 'account_suspended', 'suspended'],
    ['AccountDeactivated', 'Account is deactivated', 'account_deactivated', 'deactivated'],
  ])('explains %s on both surfaces', async (error, message, reason, state) => {
    http.route({
      match: /\.getProfile\?/,
      respond: () => Response.json({ error, message }, { status: 400 }),
    });
    const result = await runToolContract(bskyGetProfile, { actor });
    const failure = {
      code: JsonRpcErrorCode.Forbidden,
      message: expect.stringContaining(message),
      data: { reason, actor },
    };
    expect(result.structuredContent).toMatchObject({
      error: {
        ...failure,
        data: {
          ...failure.data,
          retryable: false,
          recovery: { hint: expect.stringContaining(state) },
        },
      },
    });
    for (const value of [actor, message, reason, 'Retrying'])
      expect(textOf(result)).toContain(value);
    await expect(resource()).rejects.toMatchObject(failure);
    expect(http.calls).toHaveLength(2);
  });

  it.each([
    ['OtherError', 'Not Found in unrelated context'],
    ['OtherError', 'Profile not found'],
    ['InvalidRequest', 'Record not found'],
  ])('preserves only the XRPC fields of %s %s', async (error, message) => {
    http.route({
      match: /\.getProfile\?/,
      respond: () => Response.json({ error, message, extra: 'SECRET' }, { status: 400 }),
    });
    const result = await runToolContract(bskyGetProfile, { actor });
    const failure = {
      code: JsonRpcErrorCode.InvalidParams,
      message: expect.stringContaining(`${error}: ${message}`),
    };
    expect(result.structuredContent).toMatchObject({ error: failure });
    expect(textOf(result)).toContain(message);
    expect(JSON.stringify(result)).not.toMatch(/actor_not_found|SECRET/);
    await expect(resource()).rejects.toMatchObject(failure);
  });

  it.each([400, 403])(
    'does not infer an account status from malformed or unrelated HTTP %i errors',
    async (status) => {
      const body =
        status === 400
          ? { error: { hidden: 'SECRET' }, message: ['Profile not found'] }
          : { error: 'AccountTakedown' };
      http.route({ match: /\.getProfile\?/, respond: () => Response.json(body, { status }) });
      const result = await runToolContract(bskyGetProfile, { actor });
      expect(result.structuredContent).toMatchObject({ error: { data: { status } } });
      expect(JSON.stringify(result)).not.toMatch(/SECRET|account_suspended|actor_not_found/);
      await expect(resource()).rejects.toMatchObject({ data: { status } });
    },
  );
});

describe('batch profiles', () => {
  const serve = (body: unknown) =>
    http.route({
      match: /\.getProfiles\?/,
      respond: () => Response.json(body),
    });

  it('preserves cancellation during a batch without issuing another request', async () => {
    const caller = new AbortController();
    http.route({
      match: /\.getProfiles\?/,
      respond: (request) =>
        new Promise<Response>((_resolve, reject) => {
          request.signal.addEventListener('abort', () => reject(request.signal.reason), {
            once: true,
          });
          caller.abort();
        }),
    });
    const pending = getBlueskyService().getProfiles(
      [actor],
      createMockContext({ signal: caller.signal }),
    );
    await expect(pending).rejects.toMatchObject({
      code: JsonRpcErrorCode.RequestCancelled,
      data: { errorSource: 'FetchAborted' },
    });
    expect(http.calls[0]?.request.signal.aborted).toBe(true);
    expect(http.calls).toHaveLength(1);
  });

  it.each([
    { ...profile, handle: 'second.test' },
    { ...profile, followersCount: 700 },
  ])('refuses conflicting rows with the same DID (%j)', async (other) => {
    serve({ profiles: [profile, other] });
    const result = await runToolContract(bskyGetProfiles, { actors: [actor, other.handle] });
    expect(result.structuredContent).toMatchObject({
      error: { data: { reason: 'profile_match_unknown' } },
    });
    expect(textOf(result)).toContain('profile_match_unknown');
    expect(textOf(result)).toContain('bsky_get_profile');
  });

  it('keeps retries within one 45 second deadline', async () => {
    vi.useFakeTimers();
    http.route({
      match: /\.getProfiles\?/,
      respond: (request) =>
        new Promise<Response>((_resolve, reject) => {
          request.signal.addEventListener('abort', () => reject(request.signal.reason), {
            once: true,
          });
        }),
    });
    const pending = getBlueskyService()
      .getProfiles([actor], createMockContext())
      .then(
        () => undefined,
        (error: unknown) => error,
      );
    await vi.advanceTimersByTimeAsync(45_000);
    expect(http.calls.length).toBeGreaterThan(1);
    expect(http.calls.every(({ request }) => request.signal.aborted)).toBe(true);
    expect(await pending).toMatchObject({ code: JsonRpcErrorCode.Timeout });
  });

  it('matches reordered results once per DID and preserves original missing references', async () => {
    const second = { did: 'did:plc:Mixed', handle: 'second.test' };
    const detail = {
      ...profile,
      followersCount: 0,
      associated: { lists: 0, labeler: false },
      links: [
        {
          uri: 'at://did:plc:test/app.bsky.actor.link/a',
          cid: 'cid',
          url: 'https://example.org',
          title: '',
          labels: [{ val: 'warning' }],
        },
      ],
      verification: {
        verifiedStatus: 'future',
        trustedVerifierStatus: 'none',
        verifications: [
          {
            issuer: 'did:plc:abc',
            uri: 'at://did:plc:abc/app.bsky.graph.verification/b',
            createdAt: '2024-01-01T00:00:00Z',
            isValid: false,
          },
        ],
      },
    };
    const raw = {
      ...detail,
      pinnedPost: { uri: 'at://did:plc:test/app.bsky.feed.post/c' },
      viewer: { private: true },
    };
    serve({ profiles: [second, raw, raw] });
    const missing = [
      '@Ghost.test',
      'did:plc:mixed',
      'bsky.app/profile/missing.test?foo=bar',
      '@Ghost.test',
    ];
    const actors = [
      '@TEST.example',
      'https://bsky.app/profile/did:plc:Mixed',
      profile.did,
      ...missing,
    ];
    const result = await runToolContract(bskyGetProfiles, { actors });
    expect(http.calls).toHaveLength(1);
    expect(new URL(http.calls[0]!.request.url).searchParams.getAll('actors')).toEqual([
      'TEST.example',
      second.did,
      profile.did,
      'Ghost.test',
      'did:plc:mixed',
      'missing.test',
      'Ghost.test',
    ]);
    expect(result.structuredContent).toEqual({
      profiles: [{ ...detail, pinnedPostUri: raw.pinnedPost.uri }, second],
      notFound: missing,
    });
    const text = textOf(result);
    for (const value of [
      '0 followers',
      'labeler: false',
      'warning',
      'future',
      'isValid: false',
      raw.pinnedPost.uri,
      second.did,
      ...missing,
    ])
      expect(text).toContain(value);
    expect(text.indexOf('## test.example')).toBeLessThan(text.indexOf('## second.test'));
    expect(text.match(/@Ghost\.test/g)).toHaveLength(2);
  });

  it('renders both arrays when every actor is omitted', async () => {
    serve({ profiles: [] });
    const result = await runToolContract(bskyGetProfiles, { actors: [actor] });
    expect(result.structuredContent).toEqual({ profiles: [], notFound: [actor] });
    expect(textOf(result)).toBe('**Profiles:** 0\n\n**Not found:** 1\n\n    test.example');
  });

  it('accepts 25 entries with a deduplicated response', async () => {
    serve({ profiles: [profile] });
    const result = await runToolContract(bskyGetProfiles, { actors: Array(25).fill(actor) });
    expect(result.structuredContent).toEqual({ profiles: [profile], notFound: [] });
    expect(textOf(result)).toContain('**Not found:** 0');
    expect(http.calls).toHaveLength(1);
    expect(new URL(http.calls[0]!.request.url).searchParams.getAll('actors')).toHaveLength(25);
  });

  it('keeps differently cased handles for the same account equivalent', async () => {
    serve({ profiles: [profile, { ...profile, handle: 'TEST.example' }] });
    const result = await runToolContract(bskyGetProfiles, { actors: [actor, profile.did] });
    expect(result.structuredContent).toEqual({ profiles: [profile], notFound: [] });
    expect(textOf(result)).toContain('**Profiles:** 1');
  });

  it.each([[], Array(26).fill(actor), [actor, 'malformed']].map((actors) => ({ actors })))(
    'rejects invalid actor lists before fetching ($actors)',
    async ({ actors }) => {
      const result = await runToolContract(bskyGetProfiles, { actors });
      expect(result.isError).toBe(true);
      expect(textOf(result)).toContain(actors.length === 2 ? 'actors.1' : 'actors');
      expect(http.calls).toHaveLength(0);
    },
  );

  it.each(
    [
      [profile, { ...profile, did: 'did:plc:different' }],
      [profile, profile],
      [{ ...profile, handle: 'renamed.test' }],
    ].map((profiles) => ({ profiles })),
  )('refuses to guess omissions for $profiles', async ({ profiles }) => {
    serve({ profiles });
    const result = await runToolContract(bskyGetProfiles, { actors: [actor, 'ghost.test'] });
    expect(result.structuredContent).toMatchObject({
      error: {
        data: {
          reason: 'profile_match_unknown',
          recovery: { hint: expect.stringContaining('bsky_get_profile') },
        },
      },
    });
    expect(textOf(result)).toContain('profile_match_unknown');
    expect(http.calls).toHaveLength(1);
  });

  it.each([
    {},
    { profiles: [{}] },
    { profiles: [{ ...profile, did: 'wrong' }] },
    { profiles: [{ ...profile, links: [{ labels: [{}] }] }] },
  ])('treats malformed results as upstream errors (%j)', async (body) => {
    serve(body);
    const result = await runToolContract(bskyGetProfiles, { actors: [actor] });
    expect(result.structuredContent).toMatchObject({
      error: { code: JsonRpcErrorCode.ServiceUnavailable },
    });
    expect(textOf(result)).toContain('app.bsky.actor.getProfiles');
  });
});
