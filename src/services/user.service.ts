import { NotFoundError } from '../core/exceptions';
import { UserInDB } from '../models/user.model';
import { UserRepository } from '../repositories/user.repository';
import { User, UserUpdateInput } from '../schemas/user.schema';
import type { Identity } from './auth.service';

/** @throws NotFoundError */
export async function getById(db: D1Database, id: string): Promise<User> {
  const user = await new UserRepository(db).findById(id);
  if (!user) throw new NotFoundError('User not found');
  return toResponse(user);
}

/**
 * The user of an identity verified by the identity provider: the one with
 * that subject, else the one with that email (signed in before with another
 * subject, e.g. another provider), else a new user with the "user" role.
 * The caller must have checked that the provider verified the email.
 */
export async function findOrCreateForSignIn(db: D1Database, identity: Identity, name: string): Promise<User> {
  const repository = new UserRepository(db);
  const email = identity.email.trim().toLowerCase();
  const existing = (await repository.findBySubject(identity.subject)) ?? (await repository.findByEmail(email));
  if (existing) return toResponse(existing);

  const now = new Date().toISOString();
  const user = await repository.create({
    id: crypto.randomUUID(),
    subject: identity.subject,
    email,
    name,
    roles: JSON.stringify(['user']),
    active_services: JSON.stringify([]),
    created_at: now,
    updated_at: now,
  });
  return toResponse(user);
}

export async function getBySubject(db: D1Database, subject: string): Promise<User | null> {
  const user = await new UserRepository(db).findBySubject(subject);
  return user ? toResponse(user) : null;
}

/**
 * Update the fields sent and return the updated user.
 *
 * @throws NotFoundError the user does not exist
 */
export async function update(db: D1Database, id: string, input: UserUpdateInput): Promise<User> {
  const repository = new UserRepository(db);
  const fields: Record<string, string> = {};
  for (const [key, value] of Object.entries(input)) {
    if (value !== undefined) {
      fields[key] = Array.isArray(value) ? JSON.stringify(value) : value;
    }
  }

  if (Object.keys(fields).length > 0) {
    fields.updated_at = new Date().toISOString();
    if (!(await repository.update(id, fields))) throw new NotFoundError('User not found');
  }

  const user = await repository.findById(id);
  if (!user) throw new NotFoundError('User not found');
  return toResponse(user);
}

function toResponse(user: UserInDB): User {
  return {
    ...user,
    roles: JSON.parse(user.roles || '["user"]'),
    active_services: JSON.parse(user.active_services || '[]'),
  };
}
