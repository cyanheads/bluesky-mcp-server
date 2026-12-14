/** @fileoverview Account diagnoses shared by the public profile tool and resource. */
import type { Context } from '@cyanheads/mcp-ts-core';
import { forbidden, JsonRpcErrorCode, McpError, notFound } from '@cyanheads/mcp-ts-core/errors';
import { getBlueskyService } from './bluesky-service.js';
import { httpStatus, xrpcError } from './xrpc.js';

/** Translate only single-account rejections. Batch omissions carry no diagnosis. */
export async function lookupProfile(actor: string, ctx: Context) {
  try {
    return await getBlueskyService().getProfile(actor, ctx);
  } catch (err) {
    ctx.signal.throwIfAborted();
    if (!(err instanceof McpError) || err.code !== JsonRpcErrorCode.InvalidParams) throw err;
    const status = httpStatus(err);
    if (status !== undefined && status !== 400) throw err;
    const { error, message } = xrpcError(err);
    if (error === 'InvalidRequest' && message === 'Profile not found') {
      throw notFound(`Actor not found: "${actor}"`, { reason: 'actor_not_found' });
    }
    const detail = [error, message].filter(Boolean).join(': ');
    if (!detail) throw err;
    const description = `Bluesky rejected the profile lookup for "${actor}": ${detail}`;
    if (error === 'AccountTakedown' || error === 'AccountDeactivated') {
      throw forbidden(description, {
        actor,
        reason: error === 'AccountTakedown' ? 'account_suspended' : 'account_deactivated',
      });
    }
    throw new McpError(err.code, description, { actor, status });
  }
}
