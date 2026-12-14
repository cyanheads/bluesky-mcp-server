/** @fileoverview Fetch up to 25 detailed public profiles in one AppView request. */
import { tool, z } from '@cyanheads/mcp-ts-core';
import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import { formatProfile } from '@/mcp-server/tools/profile-format.js';
import { ACTOR_REF_MESSAGE, ACTOR_REF_REGEX } from '@/services/bluesky/at-syntax.js';
import { getBlueskyService } from '@/services/bluesky/bluesky-service.js';
import { ProfileSchema } from '@/services/bluesky/profile-view.js';

/** Resolve a batch without issuing a follow-up lookup for any omitted actor. */
export const bskyGetProfiles = tool('bsky_get_profiles', {
  title: 'Get Bluesky Profiles',
  description:
    'Fetch detailed profiles for 1–25 accounts in one request, including verification, creation dates and follower counts. Bluesky omits unavailable accounts without explanation. Use bsky_get_profile for an individual diagnosis.',
  annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: true },
  input: z.object({
    actors: z
      .array(
        z
          .string()
          .min(1)
          .max(2048)
          .regex(ACTOR_REF_REGEX, ACTOR_REF_MESSAGE)
          .describe('Handle, @handle, DID or bsky.app profile URL.'),
      )
      .min(1)
      .max(25)
      .describe('Accounts to look up in order, e.g. ["bsky.app", "pfrazee.com"].'),
  }),
  output: z.object({
    profiles: z
      .array(ProfileSchema.describe('One public account as returned by bsky_get_profile.'))
      .describe('Detailed profiles in first-requested order, once per DID.'),
    notFound: z
      .array(z.string())
      .describe(
        'Original entries omitted by Bluesky, in request order. An omission does not establish that the account is missing.',
      ),
  }),
  errors: [
    {
      reason: 'profile_match_unknown',
      code: JsonRpcErrorCode.ServiceUnavailable,
      when: 'The returned identities cannot be matched to the requested actors unambiguously.',
      recovery: 'Use bsky_get_profile for each actor separately to resolve the identities.',
      thrownBy: 'service',
    },
  ],
  handler({ actors }, ctx) {
    return getBlueskyService().getProfiles(actors, ctx);
  },
  format: ({ profiles, notFound }) => [
    {
      type: 'text',
      text: [
        `**Profiles:** ${profiles.length}`,
        ...profiles.map(formatProfile),
        `**Not found:** ${notFound.length}`,
        ...notFound.map((ref) => `    ${ref}`),
      ].join('\n\n'),
    },
  ],
});
