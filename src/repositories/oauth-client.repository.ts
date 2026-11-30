import { eq } from 'drizzle-orm';
import { Database, getDb } from '../db/database';
import { OAuthClientInDB, oauthClients } from '../models/oauth.model';

export class OAuthClientRepository {
  private db: Database;

  constructor(d1: D1Database) {
    this.db = getDb(d1);
  }

  async create(client: OAuthClientInDB): Promise<OAuthClientInDB> {
    await this.db.insert(oauthClients).values(client).run();
    return client;
  }

  async findById(id: string): Promise<OAuthClientInDB | null> {
    return (await this.db.select().from(oauthClients).where(eq(oauthClients.id, id)).get()) ?? null;
  }
}
