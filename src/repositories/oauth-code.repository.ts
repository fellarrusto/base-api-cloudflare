import { and, eq, isNull, lt } from 'drizzle-orm';
import { Database, getDb } from '../db/database';
import { OAuthCodeInDB, oauthCodes } from '../models/oauth.model';

export class OAuthCodeRepository {
  private db: Database;

  constructor(d1: D1Database) {
    this.db = getDb(d1);
  }

  async create(code: OAuthCodeInDB): Promise<OAuthCodeInDB> {
    await this.db.insert(oauthCodes).values(code).run();
    return code;
  }

  async findByHash(hash: string): Promise<OAuthCodeInDB | null> {
    return (await this.db.select().from(oauthCodes).where(eq(oauthCodes.code_hash, hash)).get()) ?? null;
  }

  /** Mark a code as used. False if it was already used: two exchanges cannot both win. */
  async markUsed(hash: string, now: string): Promise<boolean> {
    const result = await this.db
      .update(oauthCodes)
      .set({ used_at: now })
      .where(and(eq(oauthCodes.code_hash, hash), isNull(oauthCodes.used_at)))
      .run();
    return result.meta.changes > 0;
  }

  /** Returns the number of codes deleted. */
  async deleteExpiredBefore(cutoff: string): Promise<number> {
    return (await this.db.delete(oauthCodes).where(lt(oauthCodes.expires_at, cutoff)).run()).meta.changes;
  }
}
