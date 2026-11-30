import { eq, lt } from 'drizzle-orm';
import { Database, getDb } from '../db/database';
import { OAuthRequestInDB, oauthRequests } from '../models/oauth.model';

export class OAuthRequestRepository {
  private db: Database;

  constructor(d1: D1Database) {
    this.db = getDb(d1);
  }

  async create(request: OAuthRequestInDB): Promise<OAuthRequestInDB> {
    await this.db.insert(oauthRequests).values(request).run();
    return request;
  }

  async findByStateHash(hash: string): Promise<OAuthRequestInDB | null> {
    return (await this.db.select().from(oauthRequests).where(eq(oauthRequests.state_hash, hash)).get()) ?? null;
  }

  /** Record who signed in and the consent token. */
  async setSignedIn(hash: string, userId: string, consentHash: string): Promise<void> {
    await this.db.update(oauthRequests).set({ user_id: userId, consent_hash: consentHash }).where(eq(oauthRequests.state_hash, hash)).run();
  }

  /** Remove a request once decided. False if it was already gone: one consent per request. */
  async delete(hash: string): Promise<boolean> {
    return (await this.db.delete(oauthRequests).where(eq(oauthRequests.state_hash, hash)).run()).meta.changes > 0;
  }

  /** Returns the number of requests deleted. */
  async deleteExpiredBefore(cutoff: string): Promise<number> {
    return (await this.db.delete(oauthRequests).where(lt(oauthRequests.expires_at, cutoff)).run()).meta.changes;
  }
}
