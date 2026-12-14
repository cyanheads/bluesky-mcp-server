/** @fileoverview Public detailed profile projection for both actor lookup methods. */
import { z } from '@cyanheads/mcp-ts-core';

const LabelSchema = z
  .object({
    val: z
      .string()
      .describe('Label value (content warning or moderation tag, e.g. "porn", "spam").'),
    src: z.string().exactOptional().describe('DID of the labeler that applied this label.'),
    cts: z.string().exactOptional().describe('ISO 8601 timestamp when the label was applied.'),
  })
  .describe('A moderation label applied by the AppView or a labeler service.');

/** Detailed fields exposed by single and batch lookups. */
export const ProfileSchema = z.object({
  did: z
    .string()
    .describe('Decentralized Identifier — the permanent, portable identity key for this account.'),
  handle: z.string().describe('Human-readable username, e.g. "alice.bsky.social".'),
  displayName: z
    .string()
    .exactOptional()
    .describe('Display name set by the user. May differ from the handle.'),
  description: z.string().exactOptional().describe('Biography / about text.'),
  pronouns: z
    .string()
    .exactOptional()
    .describe(
      'Free-form pronouns the account set, e.g. "they/he". Absent when it set none. Account-authored ' +
        'text bounded only by length, not a fixed vocabulary — read it as written rather than parsing it.',
    ),
  website: z
    .string()
    .exactOptional()
    .describe(
      'URL the account set as its website, in the profile field of that name rather than in the bio. ' +
        'Absent when it set none. Independent of the ordered profile links.',
    ),
  links: z
    .array(
      z
        .object({
          uri: z.string().describe('AT-URI of the profile link record.'),
          cid: z.string().describe('CID of the profile link record.'),
          url: z.string().describe('Complete destination URL.'),
          title: z
            .string()
            .exactOptional()
            .describe('Account-authored link title, when supplied, including an empty title.'),
          icon: z
            .string()
            .exactOptional()
            .describe('Icon URL when supplied, including an empty value.'),
          labels: z
            .array(LabelSchema)
            .exactOptional()
            .describe('Moderation labels on this link, when supplied.'),
        })
        .describe('One outbound profile link.'),
    )
    .exactOptional()
    .describe(
      'Profile links in upstream display order. Omitted when not supplied; an explicit empty array stays empty.',
    ),
  avatar: z.string().exactOptional().describe('URL of the profile avatar image.'),
  followersCount: z.number().exactOptional().describe('Number of accounts following this actor.'),
  followsCount: z.number().exactOptional().describe('Number of accounts this actor follows.'),
  postsCount: z.number().exactOptional().describe('Total posts authored by this actor.'),
  associated: z
    .object({
      lists: z
        .number()
        .exactOptional()
        .describe('Number of lists curated by this account, when supplied.'),
      feedgens: z
        .number()
        .exactOptional()
        .describe(
          'Number of feed generators curated by this account, when supplied. bsky_search_feeds with actor lists them.',
        ),
      starterPacks: z
        .number()
        .exactOptional()
        .describe('Number of starter packs curated by this account, when supplied.'),
      labeler: z
        .boolean()
        .exactOptional()
        .describe(
          'Whether this account is a labeler, when supplied; false is distinct from absent.',
        ),
    })
    .exactOptional()
    .describe(
      'Selected associated profile metadata. Only supplied fields appear; an empty object is distinct from absent.',
    ),
  labels: z
    .array(LabelSchema)
    .exactOptional()
    .describe('Moderation labels applied to this profile.'),
  indexedAt: z
    .string()
    .exactOptional()
    .describe('ISO 8601 timestamp when the AppView last indexed this profile.'),
  createdAt: z.string().exactOptional().describe('ISO 8601 timestamp of account creation.'),
  pinnedPostUri: z
    .string()
    .exactOptional()
    .describe('AT-URI of the pinned post, if any. Pass to bsky_get_post_thread to read it.'),
  verification: z
    .object({
      verifiedStatus: z
        .string()
        .describe(
          'Whether a trusted verifier verified this account: "valid", "invalid" (verified once, no ' +
            'longer holds), or "none". Passed through as Bluesky sends it, so another value may appear.',
        ),
      trustedVerifierStatus: z
        .string()
        .describe(
          'Whether this account is itself a trusted verifier, whose verifications Bluesky honors — ' +
            'same values as verifiedStatus.',
        ),
      verifications: z
        .array(
          z
            .object({
              issuer: z.string().describe('DID of the trusted verifier that issued it.'),
              issuerHandle: z
                .string()
                .exactOptional()
                .describe('Handle of the issuer, when Bluesky sent it.'),
              issuerDisplayName: z
                .string()
                .exactOptional()
                .describe(
                  'Display name of the issuer, when Bluesky sent it. Account-authored text.',
                ),
              uri: z.string().describe('AT-URI of the verification record.'),
              isValid: z.boolean().describe('Whether this verification still holds.'),
              createdAt: z.string().describe('ISO 8601 timestamp when it was issued.'),
            })
            .describe('One verification a trusted verifier issued for this account.'),
        )
        .describe(
          'Verifications issued by trusted verifiers — empty for an account that verifies others but ' +
            'was never verified itself.',
        ),
    })
    .exactOptional()
    .describe(
      'Bluesky verification state — what tells a verified account from a look-alike handle. Absent ' +
        'when Bluesky sent none, which it does for an account neither verified nor a trusted verifier.',
    ),
});
