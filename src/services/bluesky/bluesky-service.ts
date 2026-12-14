/**
 * @fileoverview BlueskyService — AT Protocol read client. Every read except post search goes to the
 * public AppView at https://api.bsky.app without credentials. Post search, which Bluesky's edge
 * refuses without them, runs on the app-password session in `search-session.ts`. Retry, the error
 * mapping onto each tool's declared reasons, and response normalization live here.
 * @module services/bluesky/bluesky-service
 */

import { isDeepStrictEqual } from 'node:util';
import { type Context, z } from '@cyanheads/mcp-ts-core';
import {
  configurationError,
  forbidden,
  JsonRpcErrorCode,
  McpError,
  notFound,
  serviceUnavailable,
  timeout,
  unauthorized,
  validationError,
} from '@cyanheads/mcp-ts-core/errors';
import { defaultIsTransient, fetchWithTimeout, withRetry } from '@cyanheads/mcp-ts-core/utils';
import {
  ACTOR_REF_MESSAGE,
  ACTOR_REF_REGEX,
  actorFromRef,
  DOMAIN_REGEX,
  FEED_GENERATOR_COLLECTION,
  FEED_REF_MESSAGE,
  feedGeneratorUri,
  LIST_COLLECTION,
  LIST_REF_MESSAGE,
  LIST_REF_REGEX,
  POST_COLLECTION,
  POST_URI_REF_MESSAGE,
  parseBlueskyRef,
  parseFeedRef,
  parsePostRef,
  STARTER_PACK_COLLECTION,
} from './at-syntax.js';
import {
  type CollectionKind,
  type CollectionResult,
  type DiscoveryPage,
  isListUri,
  ListDiscoveryPage,
  ListPage,
  StarterPackDiscoveryPage,
  StarterPackView,
} from './collection-records.js';
import type { PostFacet } from './post-facets.js';
import { ProfileSchema } from './profile-view.js';
import { type SearchCredentials, SearchSession } from './search-session.js';
import type {
  ActorProfile,
  ActorSummary,
  AuthorFeedResult,
  Embed,
  FeedResult,
  GraphResult,
  Label,
  PostAuthor,
  PostInteractionsResult,
  PostThreadResult,
  PostView,
  QuotedRecordKind,
  QuotesResult,
  SearchActorsResult,
  SearchFeedsResult,
  SearchPostsResult,
  ThreadGate,
  ThreadGateRule,
  ThreadPost,
  TrendsResult,
  VerificationState,
  VerificationStatus,
} from './types.js';
import {
  HTML_DOCUMENT,
  httpStatus,
  TIMEOUT_MS,
  USER_AGENT,
  withoutHtmlBody,
  type XrpcParams,
  xrpcError,
  xrpcUrl,
} from './xrpc.js';

/** @internal Public Bluesky AppView — every read except post search goes here, unauthenticated. */
const APPVIEW_URL = 'https://api.bsky.app';

/**
 * @internal A page of `generatorView`s, the envelope the catalog and `getActorFeeds` share: required
 * generator identity, sparse author-supplied metadata, and the like count only when it is a number —
 * a malformed count costs that row its count, never the page.
 */
const CatalogPageSchema = z.object({
  feeds: z.array(
    z.object({
      uri: z.string(),
      displayName: z.string(),
      description: z.string().optional(),
      creator: z.object({
        did: z.string(),
        handle: z.string(),
        displayName: z.string().optional(),
      }),
      likeCount: z.number().optional().catch(undefined),
    }),
  ),
  cursor: z.string().optional(),
});

/** @internal One feed row per generator, every absent field left absent; an empty cursor ends. */
function feedPage(raw: z.output<typeof CatalogPageSchema>): SearchFeedsResult {
  return {
    feeds: raw.feeds.map((feed) => ({
      feedUri: feed.uri,
      displayName: feed.displayName,
      ...(feed.description !== undefined ? { description: feed.description } : {}),
      creator: {
        did: feed.creator.did,
        handle: feed.creator.handle,
        ...(feed.creator.displayName !== undefined
          ? { displayName: feed.creator.displayName }
          : {}),
      },
      ...(feed.likeCount !== undefined ? { likeCount: feed.likeCount } : {}),
    })),
    ...(raw.cursor ? { cursor: raw.cursor } : {}),
  };
}

/**
 * @internal Parse an AppView response body at the service edge. A body that fails its schema is
 * Bluesky's fault: it fails as `ServiceUnavailable` with the `ZodError` as its cause, never as the
 * bare `ZodError` the framework would classify as the caller's invalid input.
 */
function parseResponse<S extends z.ZodType>(
  schema: S,
  body: unknown,
  lexicon: string,
): z.output<S> {
  const parsed = schema.safeParse(body);
  if (parsed.success) return parsed.data;
  throw serviceUnavailable(
    `Bluesky answered ${lexicon} with a response this server could not read.`,
    { lexicon },
    { cause: parsed.error },
  );
}

// ---------------------------------------------------------------------------
// Raw upstream response shapes
// ---------------------------------------------------------------------------

/** @internal Raw label object from the AppView. */
interface RawLabel {
  cts?: string;
  src?: string;
  val: string;
}

/**
 * @internal Raw `app.bsky.actor.defs#verificationState`, on every actor view — `profileViewBasic`,
 * `profileView`, and `profileViewDetailed` alike. The lexicon requires all three fields; the whole
 * object is optional, and the AppView omits it for an account that is neither verified nor a
 * trusted verifier.
 */
interface RawVerificationState {
  trustedVerifierStatus: string;
  verifications: Array<{
    createdAt: string;
    isValid: boolean;
    issuer: string;
    issuerDisplayName?: string;
    issuerHandle?: string;
    uri: string;
  }>;
  verifiedStatus: string;
}

/** @internal Raw actor view returned by several AppView endpoints. */
interface RawActorView {
  avatar?: string;
  banner?: string;
  createdAt?: string;
  description?: string;
  did: string;
  displayName?: string;
  followersCount?: number;
  followsCount?: number;
  handle: string;
  indexedAt?: string;
  labels?: RawLabel[];
  pinnedPost?: { uri?: string };
  postsCount?: number;
  pronouns?: string;
  verification?: RawVerificationState;
  website?: string;
}

/** @internal Raw post record (lexicon fields). */
interface RawPostRecord {
  createdAt?: string;
  facets?: PostFacet[];
  reply?: { parent?: { uri?: string }; root?: { uri?: string } };
  text: string;
}

/**
 * @internal Raw image view. `app.bsky.embed.images#view` names the small variant `thumb`;
 * `app.bsky.embed.gallery#viewImage` names it `thumbnail`. Both stand in for `fullsize` when it is
 * absent; neither is carried alongside it.
 */
interface RawImageView {
  alt?: string;
  fullsize?: string;
  thumb?: string;
  thumbnail?: string;
}

/**
 * @internal Raw quoted record — the `record` slot of `app.bsky.embed.record#view`. `$type` names
 * which union member arrived; only `#viewRecord` carries `author`, `value`, and `embeds`.
 */
interface RawViewRecord {
  $type?: string;
  author?: RawActorView;
  cid?: string;
  /** The quoted post's own embeds — the same `$type`-tagged views as a post's top-level `embed`. */
  embeds?: RawEmbed[];
  uri?: string;
  value?: { text?: string; facets?: PostFacet[] };
}

/** @internal Raw embed from AppView — $type discriminated. */
interface RawEmbed {
  $type?: string;
  /** Video embed fields (app.bsky.embed.video#view). */
  alt?: string;
  cid?: string;
  external?: { uri?: string; title?: string; description?: string };
  images?: RawImageView[];
  /** Gallery embed images (app.bsky.embed.gallery#view). */
  items?: RawImageView[];
  /** Media attached alongside the quote (app.bsky.embed.recordWithMedia#view) — itself a $type-tagged view. */
  media?: RawEmbed;
  playlist?: string;
  presentation?: string;
  /**
   * record#view carries the quoted post directly; recordWithMedia#view nests an
   * embed.record#view here, so the quoted post sits one level deeper at `record.record`.
   */
  record?: RawViewRecord & { record?: RawViewRecord };
  thumbnail?: string;
}

/** @internal Raw post view returned by feed, search, and thread endpoints. */
interface RawPostView {
  author: RawActorView;
  bookmarkCount?: number;
  cid: string;
  embed?: RawEmbed;
  indexedAt?: string;
  labels?: Array<{ val?: string; src?: string; cts?: string }>;
  likeCount?: number;
  quoteCount?: number;
  record: RawPostRecord;
  replyCount?: number;
  repostCount?: number;
  uri: string;
}

/**
 * @internal Raw thread node. The `thread`, `parent`, and `replies` slots are all the same
 * three-member union: `#threadViewPost` (carries `post`), `#notFoundPost` (`uri` only), and
 * `#blockedPost` (`uri` plus the blocked author's DID). There is no "more replies" member.
 */
interface RawThreadNode {
  $type?: string;
  author?: { did?: string };
  parent?: RawThreadNode;
  post?: RawPostView;
  replies?: RawThreadNode[];
  uri?: string;
}

/**
 * @internal Raw `app.bsky.feed.defs#threadgateView`, returned beside `thread` when the author
 * restricted or curated replies. `record.allow` is a union of rule objects distinguished only by
 * `$type`; an absent `allow` means anyone may reply, an empty one means nobody may.
 */
interface RawThreadGate {
  record?: {
    allow?: Array<{ $type?: string }>;
    hiddenReplies?: string[];
  };
  uri?: string;
}

/**
 * @internal Why an item sits in a feed: `app.bsky.feed.defs#reasonRepost` (carries `by`) or
 * `#reasonPin`, which arrives as a bare `$type` with nothing else on it.
 */
interface RawFeedReason {
  $type?: string;
  by?: RawActorView;
  indexedAt?: string;
}

/**
 * @internal Raw feed item — a post plus why it appears in this feed.
 * `reply` carries full parent/root post views; the same AT-URIs already reach
 * `PostView.replyToUri` / `replyRootUri` via the post record, so it is not mapped.
 */
interface RawFeedItem {
  post: RawPostView;
  reason?: RawFeedReason;
  reply?: { parent?: RawPostView; root?: RawPostView };
}

// ---------------------------------------------------------------------------
// Normalization helpers
// ---------------------------------------------------------------------------

function normalizeLabel(r: RawLabel): Label {
  return { val: r.val, ...(r.src ? { src: r.src } : {}), ...(r.cts ? { cts: r.cts } : {}) };
}

/** @internal The two statuses, verbatim. Undefined when the AppView sent no verification state. */
function verificationStatus(v: RawVerificationState | undefined): VerificationStatus | undefined {
  if (!v) return;
  return { verifiedStatus: v.verifiedStatus, trustedVerifierStatus: v.trustedVerifierStatus };
}

/**
 * @internal The full verification state for a profile lookup — the statuses and every issuance,
 * with an issuer's optional handle and display name carried only when the AppView sent them.
 */
function verificationState(v: RawVerificationState | undefined): VerificationState | undefined {
  if (!v) return;
  return {
    verifiedStatus: v.verifiedStatus,
    trustedVerifierStatus: v.trustedVerifierStatus,
    verifications: v.verifications.map((entry) => ({
      issuer: entry.issuer,
      ...(entry.issuerHandle ? { issuerHandle: entry.issuerHandle } : {}),
      ...(entry.issuerDisplayName ? { issuerDisplayName: entry.issuerDisplayName } : {}),
      uri: entry.uri,
      isValid: entry.isValid,
      createdAt: entry.createdAt,
    })),
  };
}

/** @internal An actor as the list views carry it: every profile field, verification narrowed. */
function normalizeActorSummary({ verification, ...actor }: RawActorView): ActorSummary {
  const status = verificationStatus(verification);
  return { ...normalizeActor(actor), ...(status ? { verification: status } : {}) };
}

const DetailedProfile = ProfileSchema.omit({ pinnedPostUri: true }).extend({
  pinnedPost: z.object({ uri: z.string() }).exactOptional(),
});

/** Keep the single lookup's sparse projection without weakening batch validation. */
const SingleProfile = z
  .record(z.string(), z.unknown())
  .transform((row) => {
    for (const key of [
      'displayName',
      'avatar',
      'description',
      'pronouns',
      'website',
      'createdAt',
      'indexedAt',
      'verification',
    ]) {
      if (row[key] === null) delete row[key];
    }
    for (const key of ['followersCount', 'followsCount', 'postsCount']) {
      if (typeof row[key] !== 'number') delete row[key];
    }
    if (!Array.isArray(row.labels)) delete row.labels;
    const pin = row.pinnedPost;
    if (!pin || typeof pin !== 'object' || !('uri' in pin) || !pin.uri) delete row.pinnedPost;
    return row;
  })
  .pipe(DetailedProfile);

const ProfileBatch = z.object({
  profiles: z.array(
    DetailedProfile.extend({
      did: z.string().regex(ACTOR_REF_REGEX).startsWith('did:'),
      handle: z.string().regex(DOMAIN_REGEX),
    }),
  ),
});

function unknownProfileMatch(): McpError {
  return serviceUnavailable(
    'Bluesky returned profiles that cannot be matched to the requested actors unambiguously.',
    { reason: 'profile_match_unknown' },
  );
}

function normalizeProfile(raw: z.output<typeof DetailedProfile>): ActorProfile {
  return {
    ...normalizeActor(raw),
    ...(raw.associated !== undefined ? { associated: raw.associated } : {}),
    ...(raw.links !== undefined ? { links: raw.links } : {}),
  };
}

function normalizeActor(r: RawActorView): ActorProfile {
  const verification = verificationState(r.verification);
  return {
    did: r.did,
    handle: r.handle,
    ...(r.displayName ? { displayName: r.displayName } : {}),
    ...(r.description ? { description: r.description } : {}),
    ...(r.avatar ? { avatar: r.avatar } : {}),
    ...(typeof r.followersCount === 'number' ? { followersCount: r.followersCount } : {}),
    ...(typeof r.followsCount === 'number' ? { followsCount: r.followsCount } : {}),
    ...(typeof r.postsCount === 'number' ? { postsCount: r.postsCount } : {}),
    ...(r.labels?.length ? { labels: r.labels.map(normalizeLabel) } : {}),
    ...(r.indexedAt ? { indexedAt: r.indexedAt } : {}),
    ...(r.createdAt ? { createdAt: r.createdAt } : {}),
    ...(r.pinnedPost?.uri ? { pinnedPostUri: r.pinnedPost.uri } : {}),
    ...(r.pronouns ? { pronouns: r.pronouns } : {}),
    ...(r.website ? { website: r.website } : {}),
    ...(verification ? { verification } : {}),
  };
}

/**
 * @internal Who wrote a post. The AppView attaches a `profileViewBasic` to every post view, which
 * also carries the account's own `createdAt`, its account-level moderation labels, and its pronouns
 * — account facts rather than post facts, declared by no post schema and rendered by no formatter.
 * Kept, they would reach a `structuredContent` reader alone. `bsky_get_profile` serves the rest.
 *
 * The two verification statuses are the one account fact kept: they say whether the account behind
 * the post is the verified one or a look-alike, which is what citing the post turns on.
 */
function normalizePostAuthor(r: RawActorView): PostAuthor {
  const verification = verificationStatus(r.verification);
  return {
    did: r.did,
    handle: r.handle,
    ...(r.displayName ? { displayName: r.displayName } : {}),
    ...(r.avatar ? { avatar: r.avatar } : {}),
    ...(verification ? { verification } : {}),
  };
}

/** @internal NSID prefix every Bluesky embed view shares. */
const EMBED_NSID_PREFIX = 'app.bsky.embed.';

/**
 * @internal Embed family from a `$type`, e.g. `app.bsky.embed.gallery#view` → `gallery`.
 * Matching the NSID exactly keeps `recordWithMedia` from being swallowed by the `record` branch.
 */
function embedKind(type: string): string {
  const nsid = type.split('#')[0] ?? '';
  return nsid.startsWith(EMBED_NSID_PREFIX) ? nsid.slice(EMBED_NSID_PREFIX.length) : '';
}

/** @internal Map either an `images#view` or a `gallery#view` image list onto the `images` variant. */
function normalizeImages(items: RawImageView[] | undefined): Embed {
  return {
    type: 'images',
    images: (items ?? []).map((img) => ({
      url: img.fullsize ?? img.thumb ?? img.thumbnail ?? '',
      alt: img.alt ?? '',
    })),
  };
}

/** @internal The one `app.bsky.embed.record#view` union member that is an ordinary quoted post. */
const VIEW_RECORD_TYPE = 'app.bsky.embed.record#viewRecord';

/** @internal Every other member of that union, keyed by `$type`. */
const QUOTED_RECORD_KINDS: Record<string, QuotedRecordKind> = {
  'app.bsky.embed.record#viewNotFound': 'notFound',
  'app.bsky.embed.record#viewBlocked': 'blocked',
  'app.bsky.embed.record#viewDetached': 'detached',
  'app.bsky.feed.defs#generatorView': 'generator',
  'app.bsky.graph.defs#listView': 'list',
  'app.bsky.graph.defs#starterPackViewBasic': 'starterPack',
  'app.bsky.labeler.defs#labelerView': 'labeler',
};

/**
 * @internal Classify what arrived in the quote slot. Undefined means an ordinary quoted post,
 * so the discriminant stays off the normalized embed for the common case.
 */
function quotedRecordKind(type: string | undefined): QuotedRecordKind | undefined {
  if (!type || type === VIEW_RECORD_TYPE) return;
  return QUOTED_RECORD_KINDS[type] ?? 'unknown';
}

/**
 * @internal How many levels of quote nesting are mapped, counting the post's own embed as level 0.
 *
 * The lexicon bounds nothing: `app.bsky.embed.record#viewRecord.embeds` is a union that includes
 * `record#view` and `recordWithMedia#view`, so a quoted post may declare a quoted post forever. The
 * AppView hydrates far less. Across 797 live posts carrying 61 quotes, an `embeds` key appeared
 * only on the record quoted directly by the post — never on a record nested below that. Two levels
 * therefore cover everything it sends (a quoted post's `embeds` may itself hold a
 * `recordWithMedia#view`, whose attached media sits at level 2); the third is headroom against the
 * AppView hydrating deeper later.
 *
 * Nothing past it is followed — but nothing past it vanishes either. The quote at the bound counts
 * what it did not map into `omittedEmbeds`, so an agent reading a quote sees the difference between
 * one that carried no attachments and one whose attachments this response does not include.
 */
const MAX_EMBED_DEPTH = 3;

/**
 * @internal Map a quoted post onto the `record` variant, carrying its own embeds and any media
 * attached alongside the quote. A deleted, blocked, detached, or non-post record carries
 * `recordKind` instead of text and author — those variants have no such fields, and without the
 * discriminant they read as an empty quote.
 *
 * This is the only place the nesting depth advances, so it is where the bound is applied and where
 * the count of what the bound cost is recorded.
 */
function normalizeQuote(
  rec: RawViewRecord | undefined,
  rawMedia: RawEmbed | undefined,
  depth: number,
): Embed {
  const kind = quotedRecordKind(rec?.$type);
  const attachments = rec?.embeds ?? [];
  const bounded = depth >= MAX_EMBED_DEPTH;
  const embeds = bounded
    ? []
    : attachments
        .map((e) => normalizeEmbed(e, depth + 1))
        .filter((e): e is Embed => e !== undefined);
  const media = bounded ? undefined : normalizeEmbed(rawMedia, depth + 1);
  const omitted = attachments.length - embeds.length + (rawMedia && !media ? 1 : 0);
  return {
    type: 'record',
    uri: rec?.uri ?? '',
    cid: rec?.cid ?? '',
    ...(kind ? { recordKind: kind } : {}),
    ...(rec?.value?.text ? { text: rec.value.text } : {}),
    ...(rec?.value?.facets !== undefined ? { facets: rec.value.facets } : {}),
    ...(rec?.author?.handle ? { authorHandle: rec.author.handle } : {}),
    ...(embeds.length ? { embeds } : {}),
    ...(media ? { media } : {}),
    ...(omitted > 0 ? { omittedEmbeds: omitted } : {}),
  };
}

function normalizeEmbed(r: RawEmbed | undefined, depth = 0): Embed | undefined {
  if (!r) return;
  const type = r.$type ?? '';
  switch (embedKind(type)) {
    case 'images':
      return normalizeImages(r.images);
    case 'gallery':
      return normalizeImages(r.items);
    case 'external': {
      const ext = r.external ?? {};
      return {
        type: 'external',
        uri: ext.uri ?? '',
        title: ext.title ?? '',
        description: ext.description ?? '',
      };
    }
    case 'record':
      return normalizeQuote(r.record, undefined, depth);
    case 'recordWithMedia':
      return normalizeQuote(r.record?.record, r.media, depth);
    case 'video':
      return {
        type: 'video',
        ...(r.alt ? { alt: r.alt } : {}),
        ...(r.playlist ? { playlist: r.playlist } : {}),
        ...(r.thumbnail ? { thumbnail: r.thumbnail } : {}),
        ...(r.presentation ? { presentation: r.presentation } : {}),
      };
    default:
      return { type: 'unknown', raw: type };
  }
}

function normalizePost(r: RawPostView): PostView {
  const embed = normalizeEmbed(r.embed);
  return {
    uri: r.uri,
    cid: r.cid,
    text: r.record.text,
    ...(r.record.facets !== undefined ? { facets: r.record.facets } : {}),
    author: normalizePostAuthor(r.author),
    ...(typeof r.replyCount === 'number' ? { replyCount: r.replyCount } : {}),
    ...(typeof r.repostCount === 'number' ? { repostCount: r.repostCount } : {}),
    ...(typeof r.likeCount === 'number' ? { likeCount: r.likeCount } : {}),
    ...(typeof r.quoteCount === 'number' ? { quoteCount: r.quoteCount } : {}),
    ...(typeof r.bookmarkCount === 'number' ? { bookmarkCount: r.bookmarkCount } : {}),
    ...(r.indexedAt ? { indexedAt: r.indexedAt } : {}),
    ...(r.record.createdAt ? { createdAt: r.record.createdAt } : {}),
    ...(r.labels?.length
      ? {
          labels: r.labels.map((l) => ({
            val: l.val ?? '',
            ...(l.src ? { src: l.src } : {}),
            ...(l.cts ? { cts: l.cts } : {}),
          })),
        }
      : {}),
    ...(embed ? { embed } : {}),
    ...(r.record.reply?.parent?.uri ? { replyToUri: r.record.reply.parent.uri } : {}),
    ...(r.record.reply?.root?.uri ? { replyRootUri: r.record.reply.root.uri } : {}),
  };
}

/**
 * @internal Normalize a feed item, carrying its reason through: a pin as `pinned`, a repost as
 * `repostedBy` / `repostedAt`. Feed generators pin a post to the top of the feed, and without the
 * marker it reads as the newest item.
 */
function normalizeFeedItem(item: RawFeedItem): PostView {
  const post = normalizePost(item.post);
  const type = item.reason?.$type ?? '';
  if (type.endsWith('#reasonPin')) return { ...post, pinned: true };
  const by = item.reason?.by;
  if (!by || !type.endsWith('#reasonRepost')) return post;
  return {
    ...post,
    repostedBy: {
      did: by.did,
      handle: by.handle,
      ...(by.displayName ? { displayName: by.displayName } : {}),
    },
    ...(item.reason?.indexedAt ? { repostedAt: item.reason.indexedAt } : {}),
  };
}

/**
 * @internal A quote post with the restatement of the queried post taken out of its embed. Every
 * `getQuotes` result quotes that one post, so the normalized `record` embed would repeat its text,
 * author, and attachments on every item — 27–48% of both response channels across three measured
 * pages. What stays is what the quoting post itself carries: the address and revision it points at,
 * whether that record is readable (`recordKind`), and the media it attached beside the quote. An
 * embed pointing anywhere else is left whole.
 */
function withoutRestatedTarget(post: PostView, targetUri: string): PostView {
  const embed = post.embed;
  if (embed?.type !== 'record' || embed.uri !== targetUri) return post;
  return {
    ...post,
    embed: {
      type: 'record',
      uri: embed.uri,
      cid: embed.cid,
      ...(embed.recordKind ? { recordKind: embed.recordKind } : {}),
      ...(embed.media ? { media: embed.media } : {}),
    },
  };
}

/** @internal `$type` of the thread-union member for a post that is deleted or never existed. */
const NOT_FOUND_POST_TYPE = 'app.bsky.feed.defs#notFoundPost';

/** @internal `$type` of the thread-union member for a post whose author blocks the viewer. */
const BLOCKED_POST_TYPE = 'app.bsky.feed.defs#blockedPost';

/**
 * @internal Stand-in PostView for a thread node that carries no post. Both stub members of the
 * union report the AT-URI, so it is preserved rather than blanked; a blocked node also names
 * its author's DID.
 */
function stubPost(uri: string | undefined, authorDid?: string): PostView {
  return { uri: uri ?? '', cid: '', text: '', author: { did: authorDid ?? '', handle: '' } };
}

/**
 * @internal Where a node sits in the response, which decides which of the two shortfalls apply to
 * it. `target` is the requested post, `parent` an ancestor above it, `reply` a descendant below.
 */
type ThreadNodePosition = 'target' | 'parent' | 'reply';

/**
 * @internal Normalize one thread node.
 *
 * The reply shortfall is derived, not reported: the AppView emits no "more replies" marker, so a
 * node's own `replyCount` is compared against the replies it actually returned. The `replies` key
 * tells the two cases apart — the AppView omits it entirely at the deepest level it will return
 * (`depth`), and emits it (possibly short, possibly empty) at every level above.
 *
 * A shortfall under a present `replies` key is reported as `unavailable` rather than blamed on the
 * per-post limit, because `replyCount` is a broader number than "replies that exist and were held
 * back". Measured against the live AppView over 748 threads and 94,366 nodes, 1,930 nodes reported
 * a shortfall while carrying a `replyCount` of 3 or less, and 1,244 reported `replyCount: 1` with
 * an empty `replies` array — far below the ~150–200 replies the per-post limit actually returns.
 * Re-rooting those nodes reproduces the same empty array, and `app.bsky.unspecced.getPostThreadV2`
 * answers `hasOtherReplies: false` for them: nothing is being held back, the counter simply still
 * includes replies that have left the index.
 *
 * A `parent` position suppresses that comparison while walking upward: every parent has replies the
 * request never asked for, so flagging them would report a shortfall on every parent of every
 * thread. Parent nodes carry no `replies` key of their own, so nothing below them is skipped.
 *
 * The parent chain has its own shortfall, and the AppView gives no marker for that one either: it
 * stops the chain at the requested `parentHeight` and the topmost node it returns looks exactly
 * like a conversation root. A node on the parent spine that carries a `replyToUri` and no `parent`
 * of its own is therefore a cut, not a root. The test is confined to the spine — every reply-tree
 * node also has a `replyToUri` and no `parent`, and none of them is a cut.
 */
function normalizeThread(node: RawThreadNode, position: ThreadNodePosition = 'target'): ThreadPost {
  const typeStr = node.$type ?? '';
  if (typeStr === BLOCKED_POST_TYPE) {
    return { post: stubPost(node.uri, node.author?.did), blocked: true };
  }
  if (typeStr === NOT_FOUND_POST_TYPE || !node.post) {
    return { post: stubPost(node.uri), notFound: true };
  }

  const result: ThreadPost = { post: normalizePost(node.post) };
  if (node.parent) result.parent = normalizeThread(node.parent, 'parent');
  // Wrapped rather than passed by reference: `map` would hand the index to `position`.
  if (node.replies?.length) result.replies = node.replies.map((r) => normalizeThread(r, 'reply'));

  if (position !== 'parent') {
    const unreturned = (node.post.replyCount ?? 0) - (node.replies?.length ?? 0);
    if (unreturned > 0) {
      result.truncated = true;
      result.truncationReason = node.replies ? 'unavailable' : 'depth';
      result.unreturnedReplies = unreturned;
    }
  }
  if (position !== 'reply' && !result.parent && result.post.replyToUri) {
    result.parentChainTruncated = true;
  }
  return result;
}

/** @internal `app.bsky.feed.threadgate` rule `$type`s, mapped onto the normalized rule names. */
const THREAD_GATE_RULES: Record<string, ThreadGateRule> = {
  'app.bsky.feed.threadgate#followerRule': 'follower',
  'app.bsky.feed.threadgate#followingRule': 'following',
  'app.bsky.feed.threadgate#listRule': 'list',
  'app.bsky.feed.threadgate#mentionRule': 'mentioned',
};

/**
 * @internal Normalize the threadgate view. `allow` is carried through as present-vs-absent, since
 * an absent list ("anyone may reply") and an empty one ("nobody may reply") are different facts.
 */
function normalizeThreadGate(raw: RawThreadGate | undefined): ThreadGate | undefined {
  if (!raw?.uri) return;
  const allow = raw.record?.allow;
  return {
    uri: raw.uri,
    hiddenReplies: raw.record?.hiddenReplies ?? [],
    ...(allow ? { allow: allow.map((r) => THREAD_GATE_RULES[r.$type ?? ''] ?? 'unknown') } : {}),
  };
}

// ---------------------------------------------------------------------------
// Retry and error mapping
// ---------------------------------------------------------------------------

/**
 * @internal A failure already mapped onto one of a tool's declared reasons is an answer, not a
 * transient fault, so the retry loop hands it straight back. Without this a feed generator that is
 * down — which the AppView reports as a 502 after waiting on it for seconds — would be asked four
 * times before the caller heard anything.
 */
function isTransient(err: unknown): boolean {
  if (err instanceof McpError && typeof (err.data as { reason?: unknown })?.reason === 'string') {
    return false;
  }
  return defaultIsTransient(err);
}

/** @internal Maps a failed request onto a tool's declared reason, or leaves it as classified. */
type ErrorMapper = (err: McpError) => McpError | undefined;

/** Notice sentence for an empty actor page marked `actorUnconfirmed`. */
export const UNCONFIRMED_ACTOR_NOTICE = 'Bluesky did not confirm that the account exists.';

/** One deadline for a collection operation, including handle resolution and feed budget refetches. */
export function collectionDeadlineAtMs(): number {
  return Date.now() + 45_000;
}

function collectionTimeLeftMs(ctx: Context, deadlineAtMs: number): number {
  ctx.signal.throwIfAborted();
  const remaining = deadlineAtMs - Date.now();
  if (remaining <= 0) throw timeout('The Bluesky collection read exceeded its request deadline.');
  return remaining;
}

const COLLECTION_MISSING = {
  list: { reason: 'list_not_found', message: 'List not found' },
  starterPack: { reason: 'starter_pack_not_found', message: 'Starter pack not found' },
  actor: { reason: 'actor_not_found', message: 'Profile not found' },
} as const;

function collectionNotFound(kind: keyof typeof COLLECTION_MISSING, ref: string): McpError {
  const { reason, message } = COLLECTION_MISSING[kind];
  return notFound(`${message}: ${ref}.`, { reason });
}

/**
 * Maps an AppView answer that the target does not exist onto the kind's not-found reason. For an
 * actor, a 400 `InvalidRequest` naming `Invalid AT identifier` counts too: the AppView's own
 * identifier check rejected a value that passed the input pattern, and such a value names no
 * account.
 */
function collectionError(kind: keyof typeof COLLECTION_MISSING, ref: string): ErrorMapper {
  return (err) => {
    const { error, message } = xrpcError(err);
    const status = httpStatus(err);
    if (
      ((status === 400 || status === 404) &&
        error === 'InvalidRequest' &&
        message === COLLECTION_MISSING[kind].message) ||
      (kind === 'list' && (status === 400 || status === 404) && error === 'UnknownList') ||
      (kind === 'actor' &&
        status === 400 &&
        error === 'InvalidRequest' &&
        message?.includes('Invalid AT identifier'))
    ) {
      return collectionNotFound(kind, ref);
    }
    return;
  };
}

/**
 * @internal How each cursored endpoint answers a cursor it cannot decode, measured live.
 * `getAuthorFeed` and `getQuotes` answer a bare `500 InternalServerError`, identically on every
 * attempt. `searchActors` answers `400 InvalidRequest: Invalid request`, the same body it gives any
 * other rejected parameter — but every other parameter it takes is validated before the request.
 * `searchPosts` answers `400 InvalidRequest: Invalid cursor format`, and names the parameter it
 * rejected in every other 400 too, so there the message has to name the cursor. The feed catalog
 * uses either 400 or 500 with the generic envelopes below; a different envelope keeps its ordinary
 * handling. Its generic 500 does not distinguish an invalid cursor from an internal outage. `getFeed`,
 * `getFollowers`, and `getFollows` ignore a bad cursor and answer 200, so they are absent.
 */
const BAD_CURSOR = {
  'app.bsky.feed.getAuthorFeed': [{ status: 500 }],
  'app.bsky.feed.getQuotes': [{ status: 500 }],
  'app.bsky.feed.getLikes': [{ status: 500 }],
  'app.bsky.actor.searchActors': [{ status: 400 }],
  'app.bsky.feed.searchPosts': [{ status: 400, message: /cursor/i }],
  'app.bsky.unspecced.getPopularFeedGenerators': [
    { status: 400, error: 'InvalidRequest', message: /^Invalid request$/ },
    { status: 500, error: 'InternalServerError', message: /^Internal Server Error$/ },
  ],
} satisfies Record<string, readonly BadCursorAnswer[]>;

/** @internal The status a bad cursor is answered with, and the message it must carry when set. */
interface BadCursorAnswer {
  error?: string;
  message?: RegExp;
  status: number;
}

/**
 * @internal Map the answer an endpoint gives an undecodable cursor, on a request that carried the
 * caller's cursor, onto `invalid_cursor`. That reason is final, so the retry loop leaves a 500
 * alone instead of spending seconds on the same answer. Without a cursor nothing the caller sent
 * could explain the status, and the failure keeps its ordinary handling — a 500 is retried as
 * transient, a 400 fails as it always has. The same holds for a request whose cursor Bluesky has
 * already accepted — the response budget's re-request of a page (`cursorAccepted`) — where a 500
 * cannot be the cursor.
 *
 * A 400 maps only when its envelope names `InvalidRequest`, the lexicon's parameter rejection. The
 * search session reads a 400 `ExpiredToken` / `InvalidToken` as its cue to renew the access token,
 * and a cursored search must still reach it with that body intact.
 */
function cursorError(
  err: McpError,
  cursor: string | undefined,
  lexicon: keyof typeof BAD_CURSOR,
): McpError | undefined {
  if (!cursor) return;
  const status = httpStatus(err);
  const envelope = xrpcError(err);
  const answers: readonly BadCursorAnswer[] = BAD_CURSOR[lexicon];
  const matches = answers.some(
    (answer) =>
      answer.status === status &&
      (answer.status >= 500 || envelope.error === 'InvalidRequest') &&
      (!answer.error || envelope.error === answer.error) &&
      (!answer.message || answer.message.test(envelope.message ?? '')),
  );
  if (!matches) return;
  return validationError(
    `Bluesky could not continue from the cursor this request carried: ${lexicon} answered HTTP ${status}, which is how it reports a cursor it cannot decode.`,
    { reason: 'invalid_cursor', status },
  );
}

// ---------------------------------------------------------------------------
// BlueskyService class
// ---------------------------------------------------------------------------

/**
 * AT Protocol read client. Every method reads the public AppView without credentials except
 * {@link BlueskyService.searchPosts}, which runs as the configured app-password account.
 *
 * The session is shared by every caller of the process, which is why nothing it hydrates for that
 * account — the `viewer` blocks on posts and authors — is mapped into any result.
 */
export class BlueskyService {
  /** The post-search session; absent when no app password is configured. */
  private readonly search: SearchSession | undefined;

  constructor(credentials?: SearchCredentials) {
    this.search = credentials ? new SearchSession(credentials) : undefined;
  }

  /**
   * @internal Fetch JSON with retry and timeout. Failed requests lose any HTML body, then pass
   * through `mapError`; a mapped failure is final (see {@link isTransient}).
   */
  private fetchJson<T>(
    url: string,
    operation: string,
    ctx: Context,
    options: {
      headers?: Record<string, string>;
      mapError?: ErrorMapper | undefined;
      deadlineMs?: number | undefined;
    } = {},
  ): Promise<T> {
    return withRetry(
      async ({ signal }) => {
        let response: Response;
        try {
          response = await fetchWithTimeout(url, TIMEOUT_MS, ctx, {
            headers: { 'User-Agent': USER_AGENT, Accept: 'application/json', ...options.headers },
            signal,
          });
        } catch (err) {
          if (!(err instanceof McpError)) throw err;
          const scrubbed = withoutHtmlBody(err);
          throw options.mapError?.(scrubbed) ?? scrubbed;
        }
        const text = await response.text();
        if (HTML_DOCUMENT.test(text)) {
          throw serviceUnavailable(
            'Bluesky API returned HTML — likely rate-limited or temporarily unavailable.',
          );
        }
        try {
          return JSON.parse(text) as T;
        } catch {
          throw serviceUnavailable('Bluesky API returned unparseable response.');
        }
      },
      {
        operation,
        context: ctx,
        baseDelayMs: 500,
        signal: ctx.signal,
        isTransient,
        ...(options.deadlineMs !== undefined ? { deadlineMs: options.deadlineMs } : {}),
      },
    );
  }

  /** @internal Unauthenticated GET against the public AppView. */
  private get<T>(
    lexicon: string,
    params: XrpcParams,
    ctx: Context,
    mapError?: ErrorMapper,
    deadlineMs?: number,
  ): Promise<T> {
    return this.fetchJson<T>(
      xrpcUrl(APPVIEW_URL, lexicon, params),
      `BlueskyService.${lexicon}`,
      ctx,
      {
        mapError,
        deadlineMs,
      },
    );
  }

  /** @internal GET through the search session's PDS, which proxies it to the AppView. */
  private authedGet<T>(
    lexicon: string,
    params: XrpcParams,
    ctx: Context,
    mapError: ErrorMapper,
  ): Promise<T> {
    if (!this.search) {
      throw configurationError('Post search needs BLUESKY_IDENTIFIER and BLUESKY_APP_PASSWORD.');
    }
    return this.search.run(ctx, (route) =>
      this.fetchJson<T>(
        xrpcUrl(route.serviceUrl, lexicon, params),
        `BlueskyService.${lexicon}`,
        ctx,
        { headers: route.headers, mapError },
      ),
    );
  }

  // ---------------------------------------------------------------------------
  // Public API methods
  // ---------------------------------------------------------------------------

  /**
   * Full-text post search, as the configured app-password account. The AppView drops posts from
   * accounts in a block relationship with that account; it applies no mutes. `tag` is sent without
   * a leading `#`, as the lexicon asks — both forms match the same posts live.
   */
  async searchPosts(
    params: {
      q: string;
      author?: string;
      mentions?: string;
      lang?: string;
      tag?: string;
      domain?: string;
      url?: string;
      since?: string;
      until?: string;
      sort?: 'top' | 'latest';
      limit?: number;
      cursor?: string;
    },
    ctx: Context,
  ): Promise<SearchPostsResult> {
    const lexicon = 'app.bsky.feed.searchPosts';
    const raw = await this.authedGet<{ posts: RawPostView[]; cursor?: string; hitsTotal?: number }>(
      lexicon,
      {
        q: params.q,
        ...(params.author ? { author: params.author } : {}),
        ...(params.mentions ? { mentions: params.mentions } : {}),
        ...(params.lang ? { lang: params.lang } : {}),
        ...(params.tag ? { tag: params.tag.replace(/^#+/, '') } : {}),
        ...(params.domain ? { domain: params.domain } : {}),
        ...(params.url ? { url: params.url } : {}),
        ...(params.since ? { since: params.since } : {}),
        ...(params.until ? { until: params.until } : {}),
        sort: params.sort ?? 'latest',
        limit: params.limit ?? 25,
        ...(params.cursor ? { cursor: params.cursor } : {}),
      },
      ctx,
      (err) =>
        err.code === JsonRpcErrorCode.Forbidden
          ? forbidden('Bluesky refused this search.', {
              reason: 'search_refused',
              status: httpStatus(err),
            })
          : cursorError(err, params.cursor, lexicon),
    );
    return {
      posts: (raw.posts ?? []).map(normalizePost),
      ...(raw.cursor ? { cursor: raw.cursor } : {}),
      ...(typeof raw.hitsTotal === 'number' ? { hitsTotal: raw.hitsTotal } : {}),
    };
  }

  /** Search provider catalog metadata, never post text; the upstream unspecced API may change. */
  async searchFeeds(
    params: { query: string; limit: number; cursor?: string },
    ctx: Context,
  ): Promise<SearchFeedsResult> {
    const lexicon = 'app.bsky.unspecced.getPopularFeedGenerators';
    const raw = parseResponse(
      CatalogPageSchema,
      await this.get<unknown>(
        lexicon,
        params,
        ctx,
        (err) =>
          [404, 410].includes(httpStatus(err) ?? 0)
            ? serviceUnavailable('The public Bluesky feed catalog is unavailable.', {
                reason: 'catalog_unavailable',
              })
            : cursorError(err, params.cursor, lexicon),
        45_000,
      ),
      lexicon,
    );
    return feedPage(raw);
  }

  /**
   * List the feed generators one account created, in Bluesky's order. An unknown handle is answered
   * 400 `Profile not found`, mapped to `actor_not_found`; an unknown DID is answered 200 with no
   * feeds, the same as a real account with none, so an empty first page for a DID spends one
   * profile check inside the same deadline ({@link confirmActorExists}). There is no
   * invalid-cursor answer to map: Bluesky answers any cursor with 200, so a cursor from another
   * actor or from the catalog yields a plausible wrong page rather than an error.
   */
  async getActorFeeds(
    params: { actor: string; limit: number; cursor?: string },
    ctx: Context,
  ): Promise<SearchFeedsResult> {
    const lexicon = 'app.bsky.feed.getActorFeeds';
    const deadlineAtMs = collectionDeadlineAtMs();
    const page = feedPage(
      parseResponse(
        CatalogPageSchema,
        await this.get<unknown>(
          lexicon,
          params,
          ctx,
          collectionError('actor', params.actor),
          collectionTimeLeftMs(ctx, deadlineAtMs),
        ),
        lexicon,
      ),
    );
    if (
      params.actor.startsWith('did:') &&
      !params.cursor &&
      !page.cursor &&
      page.feeds.length === 0 &&
      !(await this.confirmActorExists(params.actor, ctx, deadlineAtMs))
    ) {
      return { ...page, actorUnconfirmed: true };
    }
    return page;
  }

  /** Fetch an actor's public profile. */
  async getProfile(actor: string, ctx: Context): Promise<ActorProfile> {
    const lexicon = 'app.bsky.actor.getProfile';
    const raw = await this.get<unknown>(lexicon, { actor }, ctx, undefined, 45_000);
    return normalizeProfile(parseResponse(SingleProfile, raw, lexicon));
  }

  /** Match by identity because Bluesky omits unavailable actors without placeholder rows. */
  async getProfiles(refs: string[], ctx: Context) {
    const lexicon = 'app.bsky.actor.getProfiles';
    const requests = refs.map((ref) => ({ ref, actor: actorFromRef(ref) }));
    const actors = requests.map(({ actor }) => actor);
    const raw = await this.get<unknown>(lexicon, { actors }, ctx, undefined, 45_000);
    const batch = parseResponse(ProfileBatch, raw, lexicon);
    const profiles = new Map<string, ActorProfile>();
    const notFound: string[] = [];
    const rows = batch.profiles.map(normalizeProfile);
    const remaining = new Set(rows);
    for (const { ref, actor } of requests) {
      const matches = rows.filter((p) =>
        actor.startsWith('did:') ? p.did === actor : p.handle.toLowerCase() === actor.toLowerCase(),
      );
      const first = matches[0];
      if (!first) {
        notFound.push(ref);
        continue;
      }
      // A renamed handle or conflicting details must not make the result depend on row order.
      const selected = profiles.get(first.did) ?? first;
      for (const match of matches) {
        if (match === selected) continue;
        if (
          match.handle.toLowerCase() !== selected.handle.toLowerCase() ||
          !isDeepStrictEqual({ ...match, handle: selected.handle }, selected)
        ) {
          throw unknownProfileMatch();
        }
      }
      profiles.set(first.did, selected);
      /**
       * One returned row can satisfy both a handle and a DID. Surplus rows may be
       * aliases, so don't claim an unmatched reference was omitted in that case.
       */
      const row = matches.find((p) => remaining.has(p));
      if (row) remaining.delete(row);
    }
    if (remaining.size) throw unknownProfileMatch();
    return { profiles: [...profiles.values()], notFound };
  }

  /**
   * Get an author's recent feed. With `includePins`, the profile's pinned post arrives first on the
   * first page, beyond `limit` and whatever the filter. A cursor the AppView cannot decode fails once
   * as `invalid_cursor`.
   */
  async getAuthorFeed(
    params: {
      actor: string;
      filter?: string;
      includePins?: boolean;
      limit?: number;
      cursor?: string;
      /** Bluesky already answered a request carrying `cursor` — see {@link cursorError}. */
      cursorAccepted?: boolean;
    },
    ctx: Context,
  ): Promise<AuthorFeedResult> {
    const lexicon = 'app.bsky.feed.getAuthorFeed';
    const raw = await this.get<{ feed: RawFeedItem[]; cursor?: string }>(
      lexicon,
      {
        actor: params.actor,
        ...(params.filter ? { filter: params.filter } : {}),
        ...(params.includePins ? { includePins: true } : {}),
        limit: params.limit ?? 25,
        ...(params.cursor ? { cursor: params.cursor } : {}),
      },
      ctx,
      (err) => (params.cursorAccepted ? undefined : cursorError(err, params.cursor, lexicon)),
    );
    return {
      feed: (raw.feed ?? []).map(normalizeFeedItem),
      ...(raw.cursor ? { cursor: raw.cursor } : {}),
    };
  }

  /**
   * Read a generator or list feed without credentials. Handle authorities require one DID lookup.
   * An empty first list page without a continuation is ambiguous until getList checks existence.
   */
  async getFeed(
    params: { feed: string; limit?: number; cursor?: string; deadlineAtMs?: number },
    ctx: Context,
  ): Promise<FeedResult> {
    const record = parseBlueskyRef(params.feed);
    if (record?.kind === 'record' && record.collection === LIST_COLLECTION) {
      if (!LIST_REF_REGEX.test(params.feed)) throw validationError(FEED_REF_MESSAGE);
      const deadlineAtMs = params.deadlineAtMs ?? collectionDeadlineAtMs();
      const uri = await this.collectionUri(record, 'list', ctx, deadlineAtMs);
      const raw = await this.get<{ feed: RawFeedItem[]; cursor?: string }>(
        'app.bsky.feed.getListFeed',
        { list: uri, limit: params.limit ?? 25, cursor: params.cursor },
        ctx,
        collectionError('list', uri),
        collectionTimeLeftMs(ctx, deadlineAtMs),
      );
      if (raw.feed.length === 0 && !raw.cursor && !params.cursor) {
        await this.readListPage(uri, { limit: 1 }, ctx, deadlineAtMs);
      }
      return {
        feedUri: uri,
        posts: raw.feed.map(normalizeFeedItem),
        ...(raw.cursor ? { cursor: raw.cursor } : {}),
      };
    }
    if (record?.kind !== 'record' || record.collection !== FEED_GENERATOR_COLLECTION) {
      throw validationError(FEED_REF_MESSAGE);
    }
    const ref = record;
    const authority = await this.resolveAuthority(ref.authority, ctx, () => {
      const feed = feedGeneratorUri(ref);
      return notFound(`No Bluesky account answers to the handle "${ref.authority}" in ${feed}.`, {
        reason: 'feed_not_found',
        feed,
      });
    });
    const uri = feedGeneratorUri({ authority, rkey: ref.rkey });
    const raw = await this.get<{ feed: RawFeedItem[]; cursor?: string }>(
      'app.bsky.feed.getFeed',
      {
        feed: uri,
        limit: params.limit ?? 25,
        ...(params.cursor ? { cursor: params.cursor } : {}),
      },
      ctx,
      (err) => feedError(err, uri),
    );
    return {
      feedUri: uri,
      posts: (raw.feed ?? []).map(normalizeFeedItem),
      ...(raw.cursor ? { cursor: raw.cursor } : {}),
    };
  }

  /** Canonical collection record URI, its owner handle resolved within the collection deadline. */
  private async collectionUri(
    ref: { authority: string; collection: string; rkey: string },
    kind: 'list' | 'starterPack',
    ctx: Context,
    deadlineAtMs: number,
  ): Promise<string> {
    const uri = `at://${ref.authority}/${ref.collection}/${ref.rkey}`;
    const did = await this.resolveAuthority(
      ref.authority,
      ctx,
      () => collectionNotFound(kind, uri),
      deadlineAtMs,
    );
    return `at://${did}/${ref.collection}/${ref.rkey}`;
  }

  private async readListPage(
    uri: string,
    page: { limit: number; cursor?: string | undefined },
    ctx: Context,
    deadlineAtMs: number,
  ) {
    const { list, items, cursor } = parseResponse(
      ListPage,
      await this.get<unknown>(
        'app.bsky.graph.getList',
        { list: uri, ...page },
        ctx,
        collectionError('list', uri),
        collectionTimeLeftMs(ctx, deadlineAtMs),
      ),
      'app.bsky.graph.getList',
    );
    return { list, members: items, ...(cursor !== undefined ? { cursor } : {}) };
  }

  /** Read a list or starter pack and one page of its members. */
  async getList(
    params: { list: string; limit: number; cursor?: string | undefined },
    ctx: Context,
  ): Promise<CollectionResult> {
    const ref = parseBlueskyRef(params.list);
    if (
      ref?.kind !== 'record' ||
      (ref.collection !== LIST_COLLECTION && ref.collection !== STARTER_PACK_COLLECTION) ||
      !LIST_REF_REGEX.test(params.list)
    ) {
      throw validationError(LIST_REF_MESSAGE);
    }
    const deadlineAtMs = collectionDeadlineAtMs();
    const page = { limit: params.limit, cursor: params.cursor };
    if (ref.collection === LIST_COLLECTION) {
      const uri = await this.collectionUri(ref, 'list', ctx, deadlineAtMs);
      return { kind: 'list', ...(await this.readListPage(uri, page, ctx, deadlineAtMs)) };
    }
    const uri = await this.collectionUri(ref, 'starterPack', ctx, deadlineAtMs);
    const { starterPack } = parseResponse(
      StarterPackView,
      await this.get<unknown>(
        'app.bsky.graph.getStarterPack',
        { starterPack: uri },
        ctx,
        collectionError('starterPack', uri),
        collectionTimeLeftMs(ctx, deadlineAtMs),
      ),
      'app.bsky.graph.getStarterPack',
    );
    const backing = isListUri(starterPack.listUri)
      ? parseBlueskyRef(starterPack.listUri)
      : undefined;
    if (backing?.kind !== 'record') {
      return { kind: 'missingBackingList', starterPack, backingList: 'unreadable' };
    }
    try {
      const listUri = await this.collectionUri(backing, 'list', ctx, deadlineAtMs);
      return {
        kind: 'starterPack',
        starterPack,
        ...(await this.readListPage(listUri, page, ctx, deadlineAtMs)),
      };
    } catch (err) {
      ctx.signal.throwIfAborted();
      if (
        err instanceof McpError &&
        err.code === JsonRpcErrorCode.NotFound &&
        (err.data as { reason?: string } | undefined)?.reason === 'list_not_found'
      ) {
        return { kind: 'missingBackingList', starterPack, backingList: 'notFound' };
      }
      throw err;
    }
  }

  /**
   * Discover one collection stream for an actor with its own opaque cursor. Both endpoints answer
   * an unknown handle with 400 `Profile not found`, but an unknown DID with 200 and an empty page,
   * so a first page Bluesky sent empty for a DID goes through {@link confirmActorExists} inside
   * the same deadline. A row that does not parse is dropped and counted in `unreadable`.
   */
  async discoverCollections(
    params: { actor: string; kind: CollectionKind; limit: number; cursor?: string | undefined },
    ctx: Context,
  ): Promise<DiscoveryPage> {
    const ref = parseBlueskyRef(params.actor);
    if (ref?.kind !== 'actor') throw validationError(ACTOR_REF_MESSAGE);
    const isDid = ref.actor.startsWith('did:');
    const actor = isDid ? ref.actor : ref.actor.toLowerCase();
    const deadlineAtMs = collectionDeadlineAtMs();
    const query = { actor, limit: params.limit, cursor: params.cursor };
    const lexicon =
      params.kind === 'lists' ? 'app.bsky.graph.getLists' : 'app.bsky.graph.getActorStarterPacks';
    const raw = await this.get<unknown>(
      lexicon,
      query,
      ctx,
      collectionError('actor', ref.actor),
      collectionTimeLeftMs(ctx, deadlineAtMs),
    );
    const page: DiscoveryPage =
      params.kind === 'lists'
        ? parseResponse(ListDiscoveryPage, raw, lexicon)
        : parseResponse(StarterPackDiscoveryPage, raw, lexicon);
    if (page.unreadable) {
      ctx.log.warning('Dropped discovery rows this server could not read', {
        lexicon,
        unreadable: page.unreadable,
      });
    }
    // Rows Bluesky sent, read or not: a page of unreadable rows still shows the account exists.
    const empty =
      (page.kind === 'lists' ? page.lists : page.starterPacks).length + (page.unreadable ?? 0) ===
      0;
    if (
      isDid &&
      !params.cursor &&
      !page.cursor &&
      empty &&
      !(await this.confirmActorExists(actor, ctx, deadlineAtMs))
    ) {
      return { ...page, actorUnconfirmed: true };
    }
    return page;
  }

  /**
   * @internal Whether Bluesky confirms an account for `did`, for an endpoint that answers an
   * unknown DID with 200 and an empty page. One `app.bsky.actor.getProfile`, its retries bounded
   * by one request timeout and by what is left of `deadlineAtMs`, tells the two apart: it answers
   * an unknown account with 400 `Profile not found`, which is thrown as `actor_not_found`. Resolves
   * `true` for a profile and `false` for a check that could not finish (another 4xx, a 5xx, 429,
   * timeout, spent deadline, or unreadable body); the caller then marks its empty page
   * unconfirmed. The caller's cancellation is rethrown.
   */
  private async confirmActorExists(
    did: string,
    ctx: Context,
    deadlineAtMs: number,
  ): Promise<boolean> {
    try {
      await this.get<unknown>(
        'app.bsky.actor.getProfile',
        { actor: did },
        ctx,
        collectionError('actor', did),
        // Best effort: a hung profile check never holds a page it could only mark unconfirmed.
        Math.min(collectionTimeLeftMs(ctx, deadlineAtMs), TIMEOUT_MS),
      );
      return true;
    } catch (err) {
      ctx.signal.throwIfAborted();
      if (
        err instanceof McpError &&
        (err.data as { reason?: string } | undefined)?.reason === 'actor_not_found'
      ) {
        throw err;
      }
      ctx.log.warning('Could not confirm the Bluesky account exists; marking its empty page', {
        actor: did,
        error: err instanceof Error ? err.message : String(err),
      });
      return false;
    }
  }

  /**
   * @internal The DID an AT-URI authority names; every handle authority resolves here. A DID is
   * returned as given, without a request. A handle is lowercased, since handles are
   * case-insensitive, and costs one `resolveHandle`. A 400 whose XRPC envelope names
   * `InvalidRequest`, the AppView's answer to an unknown and a malformed handle alike, or the
   * lexicon's `HandleNotFound` becomes the caller's own not-found from `unknown`; every other
   * failure keeps its ordinary retry and classification. An answer that is not a DID fails as
   * `ServiceUnavailable` and never becomes a record URI. With `deadlineAtMs`, the lookup and its
   * retries run inside that deadline.
   */
  private async resolveAuthority(
    authority: string,
    ctx: Context,
    unknown: () => McpError,
    deadlineAtMs?: number,
  ): Promise<string> {
    if (authority.startsWith('did:')) return authority;
    const lexicon = 'com.atproto.identity.resolveHandle';
    const { did } = parseResponse(
      z.object({ did: z.string().startsWith('did:').regex(ACTOR_REF_REGEX) }),
      await this.get<unknown>(
        lexicon,
        { handle: authority.toLowerCase() },
        ctx,
        (err) => {
          const { error } = xrpcError(err);
          return httpStatus(err) === 400 &&
            (error === 'InvalidRequest' || error === 'HandleNotFound')
            ? unknown()
            : undefined;
        },
        deadlineAtMs === undefined ? undefined : collectionTimeLeftMs(ctx, deadlineAtMs),
      ),
      lexicon,
    );
    return did;
  }

  /**
   * The posts quoting one post in provider order: latest (newest first) or top (descending like count). That endpoint answers
   * a handle authority, a missing post, and a post nobody quoted alike with 200 and an empty list,
   * so a handle is resolved to its DID first, and an empty *first* page is checked against
   * `app.bsky.feed.getPosts` — the one extra request, spent only there — to tell a missing post
   * (`post_not_found`) from one with no quotes. `getPosts` itself needs the DID form, answering a
   * handle authority with 500. Each result's embed has the restated queried post taken out.
   */
  async getQuotes(
    params: {
      uri: string;
      sort?: 'latest' | 'top';
      limit?: number;
      cursor?: string;
      /** Bluesky already answered a request carrying `cursor` — see {@link cursorError}. */
      cursorAccepted?: boolean;
    },
    ctx: Context,
  ): Promise<QuotesResult> {
    const ref = parsePostRef(params.uri);
    if (!ref) throw validationError(POST_URI_REF_MESSAGE);
    const postNotFound = (why: string) =>
      notFound(`Post not found: "${params.uri}" — ${why}.`, { reason: 'post_not_found' });
    const did = await this.resolveAuthority(ref.authority, ctx, () =>
      postNotFound(`no Bluesky account answers to the handle "${ref.authority}"`),
    );
    const uri = `at://${did}/${POST_COLLECTION}/${ref.rkey}`;
    const lexicon = 'app.bsky.feed.getQuotes';
    const raw = await this.get<{ posts: RawPostView[]; cursor?: string }>(
      lexicon,
      {
        uri,
        sort: params.sort ?? 'latest',
        limit: params.limit ?? 25,
        ...(params.cursor ? { cursor: params.cursor } : {}),
      },
      ctx,
      (err) => (params.cursorAccepted ? undefined : cursorError(err, params.cursor, lexicon)),
    );
    const result: QuotesResult = {
      uri,
      posts: (raw.posts ?? []).map((p) => withoutRestatedTarget(normalizePost(p), uri)),
      ...(raw.cursor ? { cursor: raw.cursor } : {}),
    };
    if (result.posts.length > 0 || params.cursor) return result;
    const { posts: found } = await this.get<{ posts: RawPostView[] }>(
      'app.bsky.feed.getPosts',
      { uris: uri },
      ctx,
    );
    const target = found?.[0];
    if (!target) throw postNotFound('Bluesky has no post at that address');
    return typeof target.quoteCount === 'number'
      ? { ...result, quoteCount: target.quoteCount }
      : result;
  }

  /**
   * Read likers or reposters without credentials. Empty first pages and ambiguous first-page
   * repost failures check existence; populated pages never spend an extra request on counts.
   * Authority resolution, retries, and existence reads share one total request deadline.
   */
  async getPostInteractions(
    params: { uri: string; kind: 'likes' | 'reposts'; limit?: number; cursor?: string },
    ctx: Context,
  ): Promise<PostInteractionsResult> {
    const ref = parsePostRef(params.uri);
    if (!ref) throw validationError(POST_URI_REF_MESSAGE);
    return await withRetry(
      async ({ signal }) => {
        const requestCtx: Context = { ...ctx, signal };
        const postNotFound = () =>
          notFound(`Post not found: "${params.uri}".`, { reason: 'post_not_found' });
        const did = await this.resolveAuthority(ref.authority, requestCtx, postNotFound);
        const uri = `at://${did}/${POST_COLLECTION}/${ref.rkey}`;
        const checkExists = async () => {
          const { posts } = await this.get<{ posts: RawPostView[] }>(
            'app.bsky.feed.getPosts',
            { uris: uri },
            requestCtx,
          );
          if (posts.length === 0) throw postNotFound();
        };
        const query = {
          uri,
          limit: params.limit ?? 25,
          ...(params.cursor ? { cursor: params.cursor } : {}),
        };
        let actors: PostInteractionsResult['actors'];
        let cursor: string | undefined;
        if (params.kind === 'likes') {
          const lexicon = 'app.bsky.feed.getLikes';
          const raw = await this.get<{
            likes: Array<{ actor: RawActorView; createdAt: string }>;
            cursor?: string;
          }>(lexicon, query, requestCtx, (err) => cursorError(err, params.cursor, lexicon));
          actors = raw.likes.map((like) => ({
            ...normalizeActorSummary(like.actor),
            likedAt: like.createdAt,
          }));
          cursor = raw.cursor;
        } else {
          let raw: { repostedBy: RawActorView[]; cursor?: string };
          try {
            raw = await this.get('app.bsky.feed.getRepostedBy', query, requestCtx);
          } catch (err) {
            requestCtx.signal.throwIfAborted();
            if (!params.cursor && httpStatus(err) === 500) await checkExists();
            throw err;
          }
          actors = raw.repostedBy.map(normalizeActorSummary);
          cursor = raw.cursor;
        }
        if (actors.length === 0 && !params.cursor) await checkExists();
        return { uri, kind: params.kind, actors, ...(cursor ? { cursor } : {}) };
      },
      {
        operation: 'BlueskyService.getPostInteractions',
        context: ctx,
        signal: ctx.signal,
        deadlineMs: TIMEOUT_MS,
        maxRetries: 0,
      },
    ).catch((err: unknown) => {
      ctx.signal.throwIfAborted();
      throw err;
    });
  }

  /** Fetch the conversation thread for a post by AT-URI, with the author's reply gate when set. */
  async getPostThread(
    params: { uri: string; depth?: number; parentHeight?: number },
    ctx: Context,
  ): Promise<PostThreadResult> {
    const raw = await this.get<{ thread: RawThreadNode; threadgate?: RawThreadGate }>(
      'app.bsky.feed.getPostThread',
      {
        uri: params.uri,
        depth: params.depth ?? 6,
        parentHeight: params.parentHeight ?? 80,
      },
      ctx,
    );
    const threadgate = normalizeThreadGate(raw.threadgate);
    return { thread: normalizeThread(raw.thread), ...(threadgate ? { threadgate } : {}) };
  }

  /**
   * Search for actors by name / handle fragment. A cursor the AppView cannot decode fails once as
   * `invalid_cursor`.
   */
  async searchActors(
    params: { q: string; limit?: number; cursor?: string },
    ctx: Context,
  ): Promise<SearchActorsResult> {
    const lexicon = 'app.bsky.actor.searchActors';
    const raw = await this.get<{ actors: RawActorView[]; cursor?: string }>(
      lexicon,
      {
        q: params.q,
        limit: params.limit ?? 25,
        ...(params.cursor ? { cursor: params.cursor } : {}),
      },
      ctx,
      (err) => cursorError(err, params.cursor, lexicon),
    );
    return {
      actors: (raw.actors ?? []).map(normalizeActorSummary),
      ...(raw.cursor ? { cursor: raw.cursor } : {}),
    };
  }

  /** Get followers of an actor, in Bluesky's `latest` order unless `sort` asks for `top`. */
  async getFollowers(
    params: { actor: string; sort?: 'latest' | 'top'; limit?: number; cursor?: string },
    ctx: Context,
  ): Promise<GraphResult> {
    const raw = await this.get<{
      followers: RawActorView[];
      subject: RawActorView;
      cursor?: string;
    }>(
      'app.bsky.graph.getFollowers',
      {
        actor: params.actor,
        ...(params.sort ? { sort: params.sort } : {}),
        limit: params.limit ?? 25,
        ...(params.cursor ? { cursor: params.cursor } : {}),
      },
      ctx,
    );
    return {
      actors: (raw.followers ?? []).map(normalizeActorSummary),
      subject: normalizeActorSummary(raw.subject),
      ...(raw.cursor ? { cursor: raw.cursor } : {}),
    };
  }

  /** Get accounts an actor follows, in Bluesky's `latest` order unless `sort` asks for `top`. */
  async getFollows(
    params: { actor: string; sort?: 'latest' | 'top'; limit?: number; cursor?: string },
    ctx: Context,
  ): Promise<GraphResult> {
    const raw = await this.get<{ follows: RawActorView[]; subject: RawActorView; cursor?: string }>(
      'app.bsky.graph.getFollows',
      {
        actor: params.actor,
        ...(params.sort ? { sort: params.sort } : {}),
        limit: params.limit ?? 25,
        ...(params.cursor ? { cursor: params.cursor } : {}),
      },
      ctx,
    );
    return {
      actors: (raw.follows ?? []).map(normalizeActorSummary),
      subject: normalizeActorSummary(raw.subject),
      ...(raw.cursor ? { cursor: raw.cursor } : {}),
    };
  }

  /**
   * Fetch real-time trending topics (app.bsky.unspecced.getTrends — unspecced endpoint, may change).
   * Each trend is backed by a feed generator: `topic` is its record key and `link` its bsky.app
   * page, so the feed's AT-URI is parsed from `link` rather than assembled from `topic`.
   */
  async getTrends(params: { limit?: number }, ctx: Context): Promise<TrendsResult> {
    const raw = await this.get<{
      trends: Array<{
        topic: string;
        displayName?: string;
        description?: string;
        link?: string;
        startedAt?: string;
        postCount?: number;
        status?: string;
        category?: string;
        actors?: RawActorView[];
      }>;
    }>('app.bsky.unspecced.getTrends', { limit: params.limit ?? 10 }, ctx);
    return {
      trends: (raw.trends ?? []).map((t) => {
        const link = t.link?.startsWith('/') ? `https://bsky.app${t.link}` : t.link;
        const feed = link ? parseFeedRef(link) : undefined;
        return {
          topic: t.topic,
          displayName: t.displayName ?? t.topic,
          ...(t.description ? { description: t.description } : {}),
          ...(link ? { link } : {}),
          ...(feed ? { feedUri: feedGeneratorUri(feed) } : {}),
          ...(t.startedAt ? { startedAt: t.startedAt } : {}),
          ...(typeof t.postCount === 'number' ? { postCount: t.postCount } : {}),
          ...(t.status ? { status: t.status } : {}),
          ...(t.category ? { category: t.category } : {}),
          ...(t.actors?.length ? { actors: t.actors.map(normalizeActor) } : {}),
        };
      }),
    };
  }
}

/**
 * @internal Map a failed `getFeed` onto `bsky_get_feed`'s reasons. The AppView names every case in
 * its error message rather than its error name — a missing feed and a post URI both answer
 * `InvalidRequest: could not find feed`, not the lexicon's `UnknownFeed` — so the message is what
 * is matched. Unrecognized failures keep their status-derived code.
 */
function feedError(err: McpError, uri: string): McpError | undefined {
  const { error = '', message = '' } = xrpcError(err);
  const said = `${error}: ${message}`;
  if (err.code === JsonRpcErrorCode.Unauthorized) {
    return unauthorized(
      `${uri} is a personalized feed, and Bluesky serves it only to a signed-in account.`,
      { reason: 'feed_requires_login', feed: uri },
    );
  }
  if (/could not find feed|UnknownFeed/i.test(said)) {
    return notFound(`Bluesky has no feed at ${uri}.`, { reason: 'feed_not_found', feed: uri });
  }
  if (
    /could not resolve identity|feed unavailable|UpstreamFailure|Upstream server responded/i.test(
      said,
    )
  ) {
    return serviceUnavailable(
      `The feed generator behind ${uri} did not answer (Bluesky reported: ${message || error}).`,
      { reason: 'feed_unavailable', feed: uri },
    );
  }
  return;
}

// ---------------------------------------------------------------------------
// Init / accessor pattern
// ---------------------------------------------------------------------------

let _service: BlueskyService | undefined;

/**
 * Initialize the BlueskyService singleton. Call once in createApp setup(). Credentials enable post
 * search; no session is created until the first search.
 */
export function initBlueskyService(credentials?: SearchCredentials): void {
  _service = new BlueskyService(credentials);
}

/** Get the initialized BlueskyService singleton. Throws if not yet initialized. */
export function getBlueskyService(): BlueskyService {
  if (!_service) {
    throw new Error('BlueskyService not initialized — call initBlueskyService() in setup()');
  }
  return _service;
}
