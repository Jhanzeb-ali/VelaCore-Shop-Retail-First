import { cookies } from 'next/headers';
import { redirect } from 'next/navigation';
import { ensureRuntimeSchemaReady } from '@velacore/db/runtime.ts';
import { TursoConfigError, TursoSchemaNotReadyError } from '@velacore/db/turso.ts';
import { sanitizePublicUser } from '@velacore/server/services/auth.service.ts';
import type { AuthUser } from '@velacore/context/AuthContext.tsx';
import { SESSION_COOKIE_NAME } from './cookies.ts';
import { lookupActiveSessionByToken } from './session.ts';

export interface ServerAuthState {
  user: AuthUser | null;
  tursoError: string | null;
}

export async function getServerAuthState(): Promise<ServerAuthState> {
  const cookieStore = await cookies();
  const token = cookieStore.get(SESSION_COOKIE_NAME)?.value;

  if (!token) {
    return { user: null, tursoError: null };
  }

  try {
    await ensureRuntimeSchemaReady();
    const sessionRow = await lookupActiveSessionByToken(token);
    if (!sessionRow || !sessionRow.isActive) {
      return { user: null, tursoError: null };
    }

    const publicUser = sanitizePublicUser({ ...sessionRow, id: sessionRow.userId });
    const user: AuthUser = {
      ...publicUser,
      status: publicUser.isActive ? 'active' : 'inactive',
    };
    return { user, tursoError: null };
  } catch (err) {
    if (err instanceof TursoConfigError || err instanceof TursoSchemaNotReadyError) {
      return { user: null, tursoError: err.message };
    }
    throw err;
  }
}

export function getHomePathForRole(role: 'owner' | 'seller'): string {
  return role === 'owner' ? '/owner/dashboard' : '/seller/dashboard';
}

export async function requireServerPageAuth(requiredRole?: 'owner' | 'seller'): Promise<
  | { authorized: true; user: AuthUser }
  | { authorized: false; user: AuthUser }
> {
  const { user } = await getServerAuthState();

  if (!user) {
    redirect('/login');
  }

  if (user.mustChangePassword) {
    redirect('/change-password');
  }

  if (requiredRole === 'seller' && user.role === 'owner') {
    redirect('/owner/dashboard');
  }

  if (requiredRole === 'owner' && user.role !== 'owner') {
    return { authorized: false, user };
  }

  return { authorized: true, user };
}
