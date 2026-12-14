/** @fileoverview Fetch one Bluesky profile by handle or DID. */
import { tool, z } from '@cyanheads/mcp-ts-core';
import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import { formatProfile, ProfileOutput } from '@/mcp-server/tools/profile-format.js';
import { ACTOR_REF_MESSAGE, ACTOR_REF_REGEX, actorFromRef } from '@/services/bluesky/at-syntax.js';
import { lookupProfile } from '@/services/bluesky/lookup-profile.js';

export const bskyGetProfile = tool('bsky_get_profile', {
  title: 'Get Bluesky Profile',
  description:
    'Fetch a Bluesky actor\'s public profile by handle (e.g. "bsky.app") or DID ' +
    '(e.g. "did:plc:z72i7hdynmk6r22z27h6tvur"). Returns displayName, handle, DID, bio, pronouns, ' +
    'website, ordered profile links, follower/following/post counts, associated list/feed/starter-pack counts and labeler status when supplied, avatar URL, moderation labels, pinned post AT-URI, and ' +
    'Bluesky verification — whether the account is verified or a trusted verifier, and who verified it. ' +
    'Use this as the first step to resolve a handle to a DID before calling tools that require ' +
    'a DID or AT-URI. Handles and DIDs are interchangeable as input, and "@bsky.app" or the ' +
    "account's bsky.app page (https://bsky.app/profile/bsky.app) work as-is.",
  annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: true },
  inputAliases: { handle: 'actor' },
  input: z.object({
    actor: z
      .string()
      .min(1)
      .max(2048)
      .regex(ACTOR_REF_REGEX, ACTOR_REF_MESSAGE)
      .describe(
        'Handle (e.g. "bsky.app", "alice.bsky.social") or DID (e.g. "did:plc:z72i7hdynmk6r22z27h6tvur") of the actor to look up. ' +
          'A leading "@" ("@bsky.app") and the account\'s bsky.app page ("https://bsky.app/profile/bsky.app") are ' +
          'accepted and read as the handle or DID they carry. ' +
          'A bare name without a dot is not a handle — use bsky_search_actors to resolve one.',
      ),
  }),
  output: ProfileOutput,

  errors: [
    {
      reason: 'account_suspended',
      code: JsonRpcErrorCode.Forbidden,
      when: 'Bluesky reports an account takedown.',
      recovery:
        'Bluesky withholds this profile while the account is suspended. Retrying will not help.',
      retryable: false,
      thrownBy: 'service',
    },
    {
      reason: 'account_deactivated',
      code: JsonRpcErrorCode.Forbidden,
      when: 'Bluesky reports that the account is deactivated.',
      recovery:
        'Bluesky withholds this profile while the account is deactivated. Retrying will not help until reactivation.',
      retryable: false,
      thrownBy: 'service',
    },
    {
      reason: 'actor_not_found',
      thrownBy: 'service',
      code: JsonRpcErrorCode.NotFound,
      when: 'The handle does not resolve or the profile does not exist.',
      recovery: 'Verify the handle spelling or use bsky_search_actors to find the correct handle.',
    },
  ],

  handler(input, ctx) {
    const actor = actorFromRef(input.actor);
    ctx.log.info('Fetching Bluesky profile', { actor });
    return lookupProfile(actor, ctx);
  },

  format: (result) => [{ type: 'text', text: formatProfile(result) }],
});
