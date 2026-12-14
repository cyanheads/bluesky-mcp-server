/**
 * @fileoverview Bluesky actor public profile resource, addressable by handle or DID.
 * @module mcp-server/resources/definitions/bsky-profile
 */

import { resource, z } from '@cyanheads/mcp-ts-core';
import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import { ACTOR_REF_MESSAGE, ACTOR_REF_REGEX, actorFromRef } from '@/services/bluesky/at-syntax.js';
import { lookupProfile } from '@/services/bluesky/lookup-profile.js';

export const bskyProfileResource = resource('bsky://profile/{actor}', {
  name: 'bsky-profile',
  description:
    "A Bluesky actor's public profile, addressable by handle or DID, with or without a leading " +
    '"@" (bsky://profile/@bsky.app). Returns the same data as bsky_get_profile in injectable-context ' +
    'form — displayName, handle, DID, bio, pronouns, website, ordered links (record URI/CID, URL, optional title/icon/labels), follower/following/post counts, avatar, ' +
    'associated list/feed/starter-pack counts and labeler status when supplied (including zero, false, and an empty associated object), moderation labels, pinned post AT-URI, and Bluesky verification state (verifiedStatus, ' +
    'trustedVerifierStatus, and each verification with its issuer), absent when Bluesky sent none.',
  mimeType: 'application/json',
  params: z.object({
    actor: z
      .string()
      .transform((value, ctx) => {
        // Global decodeResourceParams would also rewrite literal DIDs such as did:web:a%3Ab.
        if (!value.includes('%') || ACTOR_REF_REGEX.test(value)) return value;
        try {
          return decodeURIComponent(value);
        } catch (error) {
          if (!(error instanceof URIError)) throw error;
          ctx.addIssue({ code: 'custom', message: ACTOR_REF_MESSAGE });
          return z.NEVER;
        }
      })
      .pipe(z.string().min(1).max(2048).regex(ACTOR_REF_REGEX, ACTOR_REF_MESSAGE))
      .describe(
        'Handle, @handle, DID or percent-encoded profile link, e.g. bsky.app%2Fprofile%2Fbsky.app. The https:// prefix is optional.',
      ),
  }),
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

  handler(params, ctx) {
    const actor = actorFromRef(params.actor);
    ctx.log.debug('Fetching Bluesky profile resource', { actor });
    return lookupProfile(actor, ctx);
  },

  list: async () => ({
    resources: [
      {
        uri: 'bsky://profile/bsky.app',
        name: 'Bluesky official profile (bsky.app)',
        mimeType: 'application/json',
      },
    ],
  }),
});
