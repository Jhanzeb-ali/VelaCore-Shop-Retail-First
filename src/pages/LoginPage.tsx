import React, { useState } from 'react';
import { Eye, EyeOff, KeyRound, Lock, ShieldCheck, Store, User } from 'lucide-react';
import { useAuth } from '../context/AuthContext.tsx';
import { PWAInstallButton } from '../components/Layout.tsx';

export const LoginPage: React.FC<{ onSuccess: (role: 'owner' | 'seller') => void }> = ({
  onSuccess,
}) => {
  const {
    needsOwnerSetup,
    requiresBootstrapSecret,
    shopName,
    shopLogoUrl,
    loginWelcomeSubtitle,
    sessionNotice,
    databaseConfigError,
    clearSessionNotice,
    loginWithCredentials,
    loginWithGoogle,
    claimOwnerAccount,
  } = useAuth();

  // Login form state
  const [identifier, setIdentifier] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);

  // First-run owner claim form state
  const [ownerFullName, setOwnerFullName] = useState('');
  const [ownerUsername, setOwnerUsername] = useState('');
  const [ownerEmail, setOwnerEmail] = useState('');
  const [ownerPassword, setOwnerPassword] = useState('');
  const [showOwnerPassword, setShowOwnerPassword] = useState(false);
  const [bootstrapSecret, setBootstrapSecret] = useState('');
  const [setupShopName, setSetupShopName] = useState('VelaCore Retail Store');
  const [setupPhone, setSetupPhone] = useState('+92 300 0000000');
  const [setupAddress, setSetupAddress] = useState('Karachi, Pakistan');

  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handleLoginSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    clearSessionNotice();
    if (!identifier.trim() || !password) {
      setError('Enter both your username/email and password.');
      return;
    }
    setSubmitting(true);
    try {
      const user = await loginWithCredentials(identifier, password);
      onSuccess(user.role);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Sign-in failed');
    } finally {
      setSubmitting(false);
    }
  };

  const handleGoogleLogin = async () => {
    setError(null);
    clearSessionNotice();
    setSubmitting(true);
    try {
      const user = await loginWithGoogle();
      onSuccess(user.role);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Google Sign-In failed');
    } finally {
      setSubmitting(false);
    }
  };

  const handleOwnerClaim = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    clearSessionNotice();
    setSubmitting(true);
    try {
      const user = await claimOwnerAccount({
        fullName: ownerFullName,
        username: ownerUsername,
        email: ownerEmail,
        password: ownerPassword,
        bootstrapSecret: requiresBootstrapSecret ? bootstrapSecret : undefined,
        shopName: setupShopName,
        contactNumber: setupPhone,
        shopAddress: setupAddress,
      });
      onSuccess(user.role);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to initialize owner account');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="min-h-screen bg-slate-50 flex flex-col justify-between p-4 sm:p-8">
      <div className="flex items-center justify-between max-w-5xl w-full mx-auto">
        <div className="flex items-center gap-2.5">
          {shopLogoUrl ? (
            <img
              src={shopLogoUrl}
              alt={shopName}
              referrerPolicy="no-referrer"
              className="h-9 w-9 rounded-lg object-cover border border-slate-200 bg-white"
            />
          ) : (
            <div className="flex h-9 w-9 items-center justify-center rounded-lg bg-blue-700 text-white font-display font-bold text-base">
              V
            </div>
          )}
          <div>
            <div className="font-display text-base font-bold text-slate-900">VelaCore</div>
            <div className="text-xs text-slate-500">Single-Shop Retail POS & Ledger</div>
          </div>
        </div>
        <PWAInstallButton />
      </div>

      <div className="my-8 max-w-md w-full mx-auto">
        <div className="rounded-xl border border-slate-200 bg-white p-6 sm:p-8 shadow-xs">
          {databaseConfigError && (
            <div role="status" className="mb-4 rounded-lg border border-amber-300 bg-amber-50 px-3.5 py-2.5 text-xs text-amber-900">
              <div className="font-semibold">Database Configuration Required</div>
              <p className="mt-1 leading-relaxed">
                {databaseConfigError} Set <code className="font-mono">TURSO_DATABASE_URL</code> (and{' '}
                <code className="font-mono">TURSO_AUTH_TOKEN</code> for remote Turso) in server
                environment variables, then restart the server.
              </p>
            </div>
          )}

          {sessionNotice && (
            <div className="mb-4 rounded-lg border border-amber-200 bg-amber-50 px-3.5 py-2.5 text-xs font-medium text-amber-800">
              {sessionNotice}
            </div>
          )}

          {needsOwnerSetup ? (
            <>
              <div className="flex items-center gap-2 text-blue-700 mb-2">
                <ShieldCheck className="h-5 w-5" />
                <span className="text-xs font-semibold uppercase tracking-wide">
                  First-Run Shop Setup
                </span>
              </div>
              <h1 className="font-display text-xl font-bold text-slate-900">
                Initialize Shop Owner Account
              </h1>
              <p className="mt-1.5 text-sm text-slate-600">
                Create the single Owner account for your VelaCore store. Public registration locks
                automatically once initialization completes.
              </p>

              {error && (
                <div role="alert" className="mt-4 rounded-lg border border-rose-200 bg-rose-50 px-3.5 py-2.5 text-xs font-medium text-rose-700">
                  {error}
                </div>
              )}

              {!requiresBootstrapSecret && (
                <>
                  <button
                    type="button"
                    disabled={submitting}
                    onClick={handleGoogleLogin}
                    className="mt-5 w-full flex items-center justify-center gap-2.5 rounded-lg border border-slate-300 bg-white px-4 py-2.5 text-sm font-medium text-slate-800 hover:bg-slate-50 disabled:opacity-60 transition-colors"
                  >
                    <Store className="h-4 w-4 text-blue-700" />
                    Claim Owner with Google Account
                  </button>

                  <div className="my-5 flex items-center gap-3 text-xs text-slate-500">
                    <div className="h-px flex-1 bg-slate-200" />
                    <span>or configure owner password</span>
                    <div className="h-px flex-1 bg-slate-200" />
                  </div>
                </>
              )}

              <form onSubmit={handleOwnerClaim} className="mt-4 space-y-3.5">
                {requiresBootstrapSecret && (
                  <div>
                    <label htmlFor="owner-bootstrap-secret" className="block text-xs font-medium text-slate-700 mb-1">
                      Owner Bootstrap Secret
                    </label>
                    <div className="relative">
                      <KeyRound className="h-4 w-4 text-slate-400 absolute left-3 top-2.5" />
                      <input
                        id="owner-bootstrap-secret"
                        type="password"
                        required
                        value={bootstrapSecret}
                        onChange={(e) => setBootstrapSecret(e.target.value)}
                        placeholder="Enter deployment bootstrap secret"
                        className="w-full rounded-lg border border-slate-300 pl-9 pr-3 py-2 text-sm focus:border-blue-600 focus:outline-none"
                      />
                    </div>
                  </div>
                )}

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div>
                    <label htmlFor="owner-fullname" className="block text-xs font-medium text-slate-700 mb-1">
                      Owner Full Name
                    </label>
                    <input
                      id="owner-fullname"
                      type="text"
                      required
                      value={ownerFullName}
                      onChange={(e) => setOwnerFullName(e.target.value)}
                      placeholder="e.g. Tariq Mahmood"
                      className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm focus:border-blue-600 focus:outline-none"
                    />
                  </div>
                  <div>
                    <label htmlFor="owner-username" className="block text-xs font-medium text-slate-700 mb-1">
                      Username
                    </label>
                    <input
                      id="owner-username"
                      type="text"
                      required
                      value={ownerUsername}
                      onChange={(e) => setOwnerUsername(e.target.value)}
                      placeholder="owner"
                      className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm focus:border-blue-600 focus:outline-none"
                    />
                  </div>
                </div>

                <div>
                  <label htmlFor="owner-email" className="block text-xs font-medium text-slate-700 mb-1">
                    Owner Email
                  </label>
                  <input
                    id="owner-email"
                    type="email"
                    required
                    value={ownerEmail}
                    onChange={(e) => setOwnerEmail(e.target.value)}
                    placeholder="owner@shop.pk"
                    className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm focus:border-blue-600 focus:outline-none"
                  />
                </div>

                <div>
                  <label htmlFor="owner-password" className="block text-xs font-medium text-slate-700 mb-1">
                    Password
                  </label>
                  <div className="relative">
                    <input
                      id="owner-password"
                      type={showOwnerPassword ? 'text' : 'password'}
                      required
                      minLength={8}
                      value={ownerPassword}
                      onChange={(e) => setOwnerPassword(e.target.value)}
                      placeholder="Min 8 chars, upper, lower & digit/symbol"
                      className="w-full rounded-lg border border-slate-300 pl-3 pr-10 py-2 text-sm focus:border-blue-600 focus:outline-none"
                    />
                    <button
                      type="button"
                      onClick={() => setShowOwnerPassword((v) => !v)}
                      aria-label={showOwnerPassword ? 'Hide password' : 'Show password'}
                      className="absolute right-2.5 top-2 text-slate-400 hover:text-slate-600 p-0.5"
                    >
                      {showOwnerPassword ? (
                        <EyeOff className="h-4 w-4" />
                      ) : (
                        <Eye className="h-4 w-4" />
                      )}
                    </button>
                  </div>
                  <p className="mt-1 text-[11px] text-slate-500">
                    Include uppercase, lowercase, and at least one number or symbol.
                  </p>
                </div>

                <div className="pt-2 border-t border-slate-100 space-y-3">
                  <div>
                    <label className="block text-xs font-medium text-slate-700 mb-1">
                      Shop Name
                    </label>
                    <input
                      type="text"
                      required
                      value={setupShopName}
                      onChange={(e) => setSetupShopName(e.target.value)}
                      className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm focus:border-blue-600 focus:outline-none"
                    />
                  </div>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <div>
                      <label className="block text-xs font-medium text-slate-700 mb-1">
                        Shop Contact
                      </label>
                      <input
                        type="text"
                        value={setupPhone}
                        onChange={(e) => setSetupPhone(e.target.value)}
                        className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm focus:border-blue-600 focus:outline-none"
                      />
                    </div>
                    <div>
                      <label className="block text-xs font-medium text-slate-700 mb-1">
                        City / Address
                      </label>
                      <input
                        type="text"
                        value={setupAddress}
                        onChange={(e) => setSetupAddress(e.target.value)}
                        className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm focus:border-blue-600 focus:outline-none"
                      />
                    </div>
                  </div>
                </div>

                <button
                  type="submit"
                  disabled={submitting}
                  className="w-full rounded-lg bg-blue-700 py-2.5 text-sm font-medium text-white hover:bg-blue-800 disabled:opacity-60 transition-colors"
                >
                  {submitting ? 'Configuring Store...' : 'Initialize VelaCore Store'}
                </button>
              </form>
            </>
          ) : (
            <>
              <h1 className="font-display text-xl font-bold text-slate-900">
                Sign in to {shopName}
              </h1>
              <p className="mt-1 text-sm text-slate-500">
                {loginWelcomeSubtitle || 'Enter your Owner or Seller credentials assigned by the shop.'}
              </p>

              {error && (
                <div role="alert" className="mt-4 rounded-lg border border-rose-200 bg-rose-50 px-3.5 py-2.5 text-xs font-medium text-rose-700">
                  {error}
                </div>
              )}

              <form onSubmit={handleLoginSubmit} className="mt-5 space-y-4">
                <div>
                  <label htmlFor="login-identifier" className="block text-xs font-medium text-slate-700 mb-1">
                    Username or Email
                  </label>
                  <div className="relative">
                    <User className="h-4 w-4 text-slate-400 absolute left-3 top-2.5" />
                    <input
                      id="login-identifier"
                      type="text"
                      required
                      autoComplete="username"
                      value={identifier}
                      onChange={(e) => setIdentifier(e.target.value)}
                      placeholder="username or email"
                      className="w-full rounded-lg border border-slate-300 pl-9 pr-3 py-2 text-sm focus:border-blue-600 focus:outline-none"
                    />
                  </div>
                </div>

                <div>
                  <label htmlFor="login-password" className="block text-xs font-medium text-slate-700 mb-1">
                    Password
                  </label>
                  <div className="relative">
                    <Lock className="h-4 w-4 text-slate-400 absolute left-3 top-2.5" />
                    <input
                      id="login-password"
                      type={showPassword ? 'text' : 'password'}
                      required
                      autoComplete="current-password"
                      value={password}
                      onChange={(e) => setPassword(e.target.value)}
                      placeholder="Enter your password"
                      className="w-full rounded-lg border border-slate-300 pl-9 pr-10 py-2 text-sm focus:border-blue-600 focus:outline-none"
                    />
                    <button
                      type="button"
                      onClick={() => setShowPassword((v) => !v)}
                      aria-label={showPassword ? 'Hide password' : 'Show password'}
                      className="absolute right-2.5 top-2 text-slate-400 hover:text-slate-600 p-0.5"
                    >
                      {showPassword ? (
                        <EyeOff className="h-4 w-4" />
                      ) : (
                        <Eye className="h-4 w-4" />
                      )}
                    </button>
                  </div>
                </div>

                <button
                  type="submit"
                  disabled={submitting}
                  className="w-full rounded-lg bg-blue-700 py-2.5 text-sm font-medium text-white hover:bg-blue-800 disabled:opacity-60 transition-colors"
                >
                  {submitting ? 'Signing in...' : 'Sign In'}
                </button>
              </form>

              <div className="my-5 flex items-center gap-3 text-xs text-slate-500">
                <div className="h-px flex-1 bg-slate-200" />
                <span>or</span>
                <div className="h-px flex-1 bg-slate-200" />
              </div>

              <button
                type="button"
                disabled={submitting}
                onClick={handleGoogleLogin}
                className="w-full flex items-center justify-center gap-2 rounded-lg border border-slate-300 bg-white px-4 py-2.5 text-sm font-medium text-slate-800 hover:bg-slate-50 disabled:opacity-60 transition-colors"
              >
                Sign in with Google
              </button>
            </>
          )}
        </div>
      </div>

      <div className="text-center text-xs text-slate-500">
        VelaCore Retail Management · Currency: PKR · Timezone: Asia/Karachi
      </div>
    </div>
  );
};
