import { redirect } from 'next/navigation';
import { getHomePathForRole, getServerAuthState } from '../lib/auth/server-session.ts';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export default async function HomePage() {
  const { user } = await getServerAuthState();

  if (!user) {
    redirect('/login');
  }

  if (user.mustChangePassword) {
    redirect('/change-password');
  }

  redirect(getHomePathForRole(user.role));
}
