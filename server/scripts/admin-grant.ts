import { phoneSchema } from '@elec/shared/api';
import { pathToFileURL } from 'node:url';
import { eq } from 'drizzle-orm';
import { loadDatabaseConfigOrExit } from '../src/config.ts';
import { createDb, type Db } from '../src/db/client.ts';
import { appUser } from '../src/db/schema/index.ts';
import { errorText } from './errorText.ts';

export type GrantResult = 'updated' | 'unchanged' | 'not_found';

const USAGE = 'usage: admin:grant|admin:revoke <email|phone>';

export async function setAdmin(db: Db, identifier: string, isAdmin: boolean): Promise<GrantResult> {
  const trimmed = identifier.trim();
  let match;
  if (trimmed.includes('@')) {
    match = eq(appUser.email, trimmed.toLowerCase());
  } else {
    const phone = phoneSchema.safeParse(trimmed);
    if (!phone.success) return 'not_found';
    match = eq(appUser.phone, phone.data);
  }
  const [user] = await db.select().from(appUser).where(match);
  if (!user) return 'not_found';
  if (user.isAdmin === isAdmin) return 'unchanged';
  await db.update(appUser).set({ isAdmin }).where(eq(appUser.id, user.id));
  return 'updated';
}

async function main(argv: string[]): Promise<void> {
  const [action, identifier] = argv;
  if ((action !== 'grant' && action !== 'revoke') || !identifier || argv.length !== 2) {
    throw new Error(USAGE);
  }
  const config = loadDatabaseConfigOrExit(process.env);
  const { db, close } = createDb(config.databaseUrl);
  try {
    const result = await setAdmin(db, identifier, action === 'grant');
    console.info(`${identifier}: ${action} ${result}`);
    if (result === 'not_found') process.exitCode = 1;
  } finally {
    await close();
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main(process.argv.slice(2)).catch((err: unknown) => {
    console.error(errorText(err));
    process.exit(1);
  });
}
