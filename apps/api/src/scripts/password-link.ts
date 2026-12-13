// A one-time link for an owner to choose their password (there is no password reset by email yet). Send them the
// link; the page sets the password once, reactivates the account if it was switched off, and ends its sessions. If
// the store requires two-factor sign-in, they set it up at their first sign-in.
//
//   npm run password-link -- --email owner@store.ua [--hours 48]
//   npm run password-link:prod -- --email owner@store.ua        (on the server, compiled)
//
// Prints the link. It works until it expires or is used; a new link doesn't cancel an older one, using any closes all.

import 'reflect-metadata';
import { AppDataSource } from '../database/data-source';
import { issuePasswordLink, PASSWORD_LINK_DEFAULT_HOURS, PASSWORD_LINK_MAX_HOURS } from '../modules/auth/password-links';

function arg(name: string): string | undefined {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : undefined;
}

async function main(): Promise<void> {
  const email = arg('email');
  const hours = Number(arg('hours') ?? PASSWORD_LINK_DEFAULT_HOURS);
  if (!email || !Number.isInteger(hours) || hours < 1 || hours > PASSWORD_LINK_MAX_HOURS) {
    console.error(`Usage: password-link --email <email> [--hours 1–${PASSWORD_LINK_MAX_HOURS}, default ${PASSWORD_LINK_DEFAULT_HOURS}]`);
    process.exit(1);
  }
  await AppDataSource.initialize();
  try {
    const admin = process.env.ADMIN_BASE_URL ?? 'http://localhost:5173';
    const issued = await issuePasswordLink(AppDataSource, email, hours, admin);
    if (!issued) throw new Error(`No user with email ${email}`);
    const { user, url } = issued;
    console.log(`Password link for ${user.email} (${user.role}), valid ${hours} hour(s):`);
    if (!user.isActive) console.log('The account is switched off: setting the password switches it on.');
    console.log(url);
  } finally {
    await AppDataSource.destroy();
  }
}

main().catch((err) => {
  console.error(`✗ ${(err as Error).message}`);
  process.exit(1);
});
