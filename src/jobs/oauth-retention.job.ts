import { logger } from '../core/logger';
import { Env } from '../core/types';
import * as oauthService from '../services/oauth.service';

/** Delete authorization codes and tokens that can no longer be used. */
export async function oauthRetentionJob(env: Env): Promise<void> {
  const deleted = await oauthService.prune(env.DB, new Date());
  logger.info('OAuth retention done', { deleted });
}
