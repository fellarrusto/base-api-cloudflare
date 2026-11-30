import { and, eq, isNull, lt } from 'drizzle-orm';
import { Database, getDb } from '../db/database';
import { OAuthTokenInDB, oauthTokens } from '../models/oauth.model';

export class OAuthTokenRepository {
  private db: Database;

  constructor(d1: D1Database) {
    this.db = getDb(d1);
  }

  async create(token: OAuthTokenInDB): Promise<OAuthTokenInDB> {
    await this.db.insert(oauthTokens).values(token).run();
    return token;
  }

  async findByAccessHash(hash: string): Promise<OAuthTokenInDB | null> {
    return (await this.db.select().from(oauthTokens).where(eq(oauthTokens.access_hash, hash)).get()) ?? null;
  }

  async findByRefreshHash(hash: string): Promise<OAuthTokenInDB | null> {
    return (await this.db.select().from(oauthTokens).where(eq(oauthTokens.refresh_hash, hash)).get()) ?? null;
  }

  /** Revoke a token. False if it was already revoked: a refresh token rotates only once. */
  async revoke(id: string, now: string): Promise<boolean> {
    const result = await this.db
      .update(oauthTokens)
      .set({ revoked_at: now })
      .where(and(eq(oauthTokens.id, id), isNull(oauthTokens.revoked_at)))
      .run();
    return result.meta.changes > 0;
  }

  /** Revoke every token of a user for a client: used when a rotated refresh token comes back. */
  async revokeAllFor(userId: string, clientId: string, now: string): Promise<void> {
    await this.db
      .update(oauthTokens)
      .set({ revoked_at: now })
      .where(and(eq(oauthTokens.user_id, userId), eq(oauthTokens.client_id, clientId), isNull(oauthTokens.revoked_at)))
      .run();
  }

  /** Returns the number of tokens deleted: the ones that cannot even be refreshed any more. */
  async deleteExpiredBefore(cutoff: string): Promise<number> {
    return (await this.db.delete(oauthTokens).where(lt(oauthTokens.refresh_expires_at, cutoff)).run()).meta.changes;
  }
}
