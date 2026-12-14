/** @fileoverview Shared rendering of a detailed public profile. */
import type { z } from '@cyanheads/mcp-ts-core';
import {
  closeQuotes,
  destinationLink,
  inlineUserText,
  quoteUserText,
  renderLabelList,
  verificationSuffix,
} from '@/mcp-server/tools/post-format.js';
import { ProfileSchema } from '@/services/bluesky/profile-view.js';

/** tools/list probes top-level fields with undefined. exactOptional() rejects that probe. */
export const ProfileOutput = ProfileSchema.partial().extend({
  did: ProfileSchema.shape.did,
  handle: ProfileSchema.shape.handle,
});

/** Frame account-authored text before joining profiles into a batch. */
export function formatProfile(result: z.output<typeof ProfileOutput>): string {
  const lines: string[] = [];
  const name = result.displayName ? inlineUserText(result.displayName) : '';
  lines.push(`## ${name || result.handle}`);
  lines.push(
    `**Handle:** @${result.handle} | **DID:** \`${result.did}\`${verificationSuffix(result.verification)}`,
  );
  /**
   * Pronouns take the inline framing rather than the blockquote: they render on a line this file
   * writes, and quoting them would push that label onto a line of its own.
   */
  if (result.pronouns) lines.push(`**Pronouns:** ${inlineUserText(result.pronouns)}`);
  if (result.description) lines.push('', ...quoteUserText(result.description));
  const counts: string[] = [];
  if (result.followersCount != null)
    counts.push(`${result.followersCount.toLocaleString()} followers`);
  if (result.followsCount != null) counts.push(`following ${result.followsCount.toLocaleString()}`);
  if (result.postsCount != null) counts.push(`${result.postsCount.toLocaleString()} posts`);
  if (counts.length) lines.push(`\n${counts.join(' · ')}`);
  if (result.associated !== undefined) {
    const fields = Object.entries(result.associated).map(([key, value]) => `${key}: ${value}`);
    lines.push(`**Associated:** ${fields.length ? fields.join(' · ') : '(empty)'}`);
  }
  /**
   * The website URL renders bare, on the same terms as the avatar: the lexicon gives the field
   * `format: "uri"`, so it is a URL by construction and carries no line break to escape with.
   * Both share one leading blank line, whichever of them the account set.
   */
  const urls: string[] = [];
  if (result.website) urls.push(`**Website:** ${result.website}`);
  if (result.avatar) urls.push(`**Avatar:** ${result.avatar}`);
  if (urls.length) lines.push('', ...urls);
  if (result.links !== undefined) {
    lines.push('', `**Profile links:** ${result.links.length}`);
    for (const [i, link] of result.links.entries()) {
      lines.push(
        '',
        `**Profile link ${i + 1}:**`,
        `**AT-URI:** ${destinationLink(link.uri)} | **CID:** ${inlineUserText(link.cid)}`,
        `**Destination:** ${destinationLink(link.url)}`,
      );
      if (link.title !== undefined) {
        lines.push(
          `**Title:**${link.title === '' ? ' (empty)' : ''}`,
          ...quoteUserText(link.title),
        );
      }
      if (link.icon !== undefined)
        lines.push(`**Icon:** ${link.icon === '' ? '(empty)' : `!${destinationLink(link.icon)}`}`);
      if (link.labels !== undefined)
        lines.push(
          `**Labels:** ${link.labels.length}${link.labels.length ? ` · ${renderLabelList(link.labels)}` : ''}`,
        );
    }
  }
  if (result.pinnedPostUri) lines.push(`**Pinned post AT-URI:** \`${result.pinnedPostUri}\``);
  if (result.labels?.length) lines.push(`**Labels:** ${renderLabelList(result.labels)}`);
  if (result.createdAt) lines.push(`**Joined:** ${result.createdAt}`);
  if (result.indexedAt) lines.push(`**Indexed:** ${result.indexedAt}`);
  /**
   * One line per issuance, last and after a blank line so no line below can continue the list. The
   * issuer's display name is the issuer's own writing, so it takes the inline framing; the handle
   * and DID beside it are lexicon-typed identifiers.
   */
  const issued = result.verification?.verifications ?? [];
  if (issued.length) {
    lines.push('', '**Verifications:**');
    for (const v of issued) {
      const issuerName = v.issuerDisplayName ? inlineUserText(v.issuerDisplayName) : '';
      const who = [issuerName, v.issuerHandle ? `(@${v.issuerHandle})` : '']
        .filter(Boolean)
        .join(' ');
      lines.push(
        `- Issued by ${who ? `${who} ` : ''}\`${v.issuer}\` · isValid: ${v.isValid} · created ${v.createdAt} · \`${v.uri}\``,
      );
    }
  }
  return closeQuotes(lines).join('\n');
}
