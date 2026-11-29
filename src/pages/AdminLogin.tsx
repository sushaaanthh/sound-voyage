import { useEffect, useState, type FormEvent } from 'react';
import { useNavigate, Link } from 'react-router';
import { ShieldCheck, Lock, Mail, ArrowLeft, KeyRound, Eye, EyeOff, Loader2, CheckCircle2, AlertCircle } from 'lucide-react';
import { supabase } from '@/lib/supabase';
import { ThemeToggle } from '@/components/common/ThemeToggle';

interface AdminSessionResponse {
  authorized?: boolean;
  mfaRequired?: boolean;
  aal?: string;
  admin?: {
    id: string;
    email: string;
    fullName: string;
    role: string;
    mfaEnforced: boolean;
  };
  error?: string;
}

export default function AdminLogin() {
  const navigate = useNavigate();

  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);

  const [loading, setLoading] = useState(false);
  const [checkingExisting, setCheckingExisting] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [infoMessage, setInfoMessage] = useState<string | null>(null);
  const [nonAdminNotice, setNonAdminNotice] = useState(false);

  // MFA challenge state
  const [mfaStep, setMfaStep] = useState(false);
  const [mfaFactorId, setMfaFactorId] = useState<string | null>(null);
  const [mfaCode, setMfaCode] = useState('');

  // Forgot password sub-view
  const [forgotMode, setForgotMode] = useState(false);
  const [resetSent, setResetSent] = useState(false);

  const recordAdminAuthEvent = async (accessToken: string, actionType: 'admin_login_success' | 'mfa_enrolled') => {
    try {
      await fetch('/api/admin/auth-event', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${accessToken}`,
        },
        body: JSON.stringify({ actionType }),
      });
    } catch {
      // Non-fatal audit logging failure
    }
  };

  const verifyAdminTokenAndProceed = async (accessToken: string, signOutOnDeny: boolean) => {
    const res = await fetch('/api/admin/session', {
      method: 'GET',
      headers: {
        Authorization: `Bearer ${accessToken}`,
      },
    });

    const data: AdminSessionResponse = await res.json().catch(() => ({}));

    if (!res.ok || !data.authorized) {
      if (signOutOnDeny) {
        await supabase.auth.signOut().catch(() => {});
      } else if (res.status === 403) {
        setNonAdminNotice(true);
      }
      if (signOutOnDeny) {
        setError(data.error || 'Access denied. This portal is restricted to authorized Sound Voyage administrators.');
      }
      return false;
    }

    if (data.mfaRequired) {
      const { data: factorsData, error: factorsError } = await supabase.auth.mfa.listFactors();
      const verifiedTotp = factorsData?.totp?.find((f) => f.status === 'verified');
      if (factorsError || !verifiedTotp) {
        if (signOutOnDeny) {
          await supabase.auth.signOut().catch(() => {});
        }
        setError('Two-factor authentication is required for this administrator account, but no verified TOTP factor is available.');
        return false;
      }
      setMfaFactorId(verifiedTotp.id);
      setMfaStep(true);
      setError(null);
      setInfoMessage('Enter the 6-digit verification code from your authenticator app to complete sign-in.');
      return true;
    }

    if (signOutOnDeny) {
      await recordAdminAuthEvent(accessToken, 'admin_login_success');
    }
    navigate('/admin/dashboard', { replace: true });
    return true;
  };

  useEffect(() => {
    let active = true;
    const checkExistingSession = async () => {
      try {
        const { data: { session } } = await supabase.auth.getSession();
        if (!active || !session?.access_token) return;
        await verifyAdminTokenAndProceed(session.access_token, false);
      } catch {
        // Ignore transient initial session check errors
      } finally {
        if (active) setCheckingExisting(false);
      }
    };
    void checkExistingSession();
    return () => {
      active = false;
    };
  }, []);

  const handlePasswordSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    setInfoMessage(null);
    setNonAdminNotice(false);

    const normalizedEmail = email.trim().toLowerCase();
    if (!normalizedEmail || !password) {
      setError('Please enter your administrator email and password.');
      return;
    }

    setLoading(true);
    try {
      const { data, error: signInError } = await supabase.auth.signInWithPassword({
        email: normalizedEmail,
        password,
      });

      if (signInError || !data.session?.access_token) {
        setError(signInError?.message || 'Invalid administrator credentials.');
        return;
      }

      await verifyAdminTokenAndProceed(data.session.access_token, true);
    } catch {
      setError('Unable to reach authentication service. Please try again.');
    } finally {
      setLoading(false);
    }
  };

  const handleMfaSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);

    const cleanCode = mfaCode.replace(/\s+/g, '');
    if (!mfaFactorId || !/^\d{6}$/.test(cleanCode)) {
      setError('Please enter a valid 6-digit authenticator code.');
      return;
    }

    setLoading(true);
    try {
      const { error: challengeError } = await supabase.auth.mfa.challengeAndVerify({
        factorId: mfaFactorId,
        code: cleanCode,
      });

      if (challengeError) {
        setError(challengeError.message || 'Verification code invalid or expired.');
        return;
      }

      const { data: { session } } = await supabase.auth.getSession();
      if (!session?.access_token) {
        setError('Session expired during MFA verification. Please sign in again.');
        setMfaStep(false);
        return;
      }

      await recordAdminAuthEvent(session.access_token, 'admin_login_success');
      navigate('/admin/dashboard', { replace: true });
    } catch {
      setError('Failed to verify authentication code. Please try again.');
    } finally {
      setLoading(false);
    }
  };

  const handleForgotPasswordSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    setResetSent(false);

    const normalizedEmail = email.trim().toLowerCase();
    if (!normalizedEmail) {
      setError('Enter your administrator email address to receive a recovery link.');
      return;
    }

    setLoading(true);
    try {
      const { error: resetError } = await supabase.auth.resetPasswordForEmail(normalizedEmail, {
        redirectTo: `${window.location.origin}/update-password`,
      });
      if (resetError) {
        setError(resetError.message || 'Could not send password recovery email.');
        return;
      }
      setResetSent(true);
    } catch {
      setError('Unable to process password recovery right now.');
    } finally {
      setLoading(false);
    }
  };

  const handleCancelMfa = async () => {
    await supabase.auth.signOut().catch(() => {});
    setMfaStep(false);
    setMfaFactorId(null);
    setMfaCode('');
    setInfoMessage(null);
    setError(null);
  };

  return (
    <div className="min-h-screen bg-background text-foreground font-sans flex flex-col justify-between p-6 md:p-10 transition-colors">
      <header className="w-full max-w-5xl mx-auto flex items-center justify-between">
        <Link
          to="/"
          className="inline-flex items-center gap-2 px-4 py-2.5 rounded-[2rem] bg-card border border-border text-sm font-semibold text-foreground hover:bg-secondary transition-colors shadow-sm"
        >
          <ArrowLeft className="w-4 h-4" />
          Back to Sound Voyage
        </Link>
        <ThemeToggle />
      </header>

      <main className="w-full max-w-md mx-auto my-8">
        <div className="bg-card border border-border rounded-[2rem] shadow-xl p-8 md:p-10">
          <div className="flex flex-col items-center text-center mb-8">
            <div className="w-16 h-16 rounded-[1.5rem] bg-primary/10 text-primary flex items-center justify-center mb-4">
              <ShieldCheck className="w-8 h-8" />
            </div>
            <p className="text-xs font-bold uppercase tracking-widest text-primary mb-1">
              Sound Voyage Administration
            </p>
            <h1 className="text-3xl font-bold font-headline tracking-tight text-foreground">
              {mfaStep ? 'Two-Factor Verification' : forgotMode ? 'Reset Admin Password' : 'Administrator Sign In'}
            </h1>
            <p className="text-sm text-muted-foreground mt-2">
              {mfaStep
                ? 'Confirm your authenticator TOTP code to unlock the operations console.'
                : forgotMode
                  ? 'Receive a verified recovery link via Supabase Auth email.'
                  : 'Authorized administrator access only. Public registration is disabled.'}
            </p>
          </div>

          {nonAdminNotice && !mfaStep && !forgotMode && (
            <div className="mb-5 p-4 rounded-2xl bg-secondary border border-border text-xs text-foreground flex items-start gap-3">
              <AlertCircle className="w-4 h-4 text-primary shrink-0 mt-0.5" />
              <span>
                Your current browser session belongs to a non-administrator role. Signing in below will switch to your administrator account.
              </span>
            </div>
          )}

          {error && (
            <div
              role="alert"
              className="mb-5 p-4 rounded-2xl bg-destructive/10 border border-destructive/30 text-sm text-destructive flex items-start gap-3"
            >
              <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
              <span>{error}</span>
            </div>
          )}

          {infoMessage && (
            <div className="mb-5 p-4 rounded-2xl bg-primary/10 border border-primary/20 text-sm text-foreground flex items-start gap-3">
              <KeyRound className="w-4 h-4 text-primary shrink-0 mt-0.5" />
              <span>{infoMessage}</span>
            </div>
          )}

          {checkingExisting ? (
            <div className="py-10 flex flex-col items-center justify-center gap-3 text-muted-foreground">
              <Loader2 className="w-6 h-6 animate-spin text-primary" />
              <span className="text-sm">Verifying session...</span>
            </div>
          ) : mfaStep ? (
            <form onSubmit={handleMfaSubmit} className="space-y-5">
              <div>
                <label htmlFor="admin-mfa-code" className="block text-sm font-semibold mb-2">
                  Authenticator 6-Digit Code
                </label>
                <div className="relative">
                  <KeyRound className="w-4 h-4 text-muted-foreground absolute left-4 top-1/2 -translate-y-1/2" />
                  <input
                    id="admin-mfa-code"
                    type="text"
                    inputMode="numeric"
                    autoComplete="one-time-code"
                    maxLength={6}
                    value={mfaCode}
                    onChange={(e) => setMfaCode(e.target.value.replace(/\D/g, '').slice(0, 6))}
                    placeholder="000000"
                    className="w-full pl-11 pr-4 py-3.5 rounded-2xl bg-input-background border border-border text-foreground tracking-[0.35em] text-center font-bold text-lg focus:outline-none focus:ring-2 focus:ring-primary"
                    required
                  />
                </div>
              </div>

              <button
                type="submit"
                disabled={loading}
                className="w-full py-3.5 rounded-2xl bg-primary text-primary-foreground font-bold shadow-md hover:opacity-95 active:scale-[0.99] transition-all disabled:opacity-60 flex items-center justify-center gap-2"
              >
                {loading && <Loader2 className="w-4 h-4 animate-spin" />}
                Verify & Open Console
              </button>

              <button
                type="button"
                onClick={handleCancelMfa}
                className="w-full py-2.5 text-sm font-semibold text-muted-foreground hover:text-foreground transition-colors"
              >
                Cancel and sign out
              </button>
            </form>
          ) : forgotMode ? (
            <form onSubmit={handleForgotPasswordSubmit} className="space-y-5">
              {resetSent && (
                <div className="p-4 rounded-2xl bg-emerald-500/10 border border-emerald-500/30 text-sm text-emerald-700 dark:text-emerald-300 flex items-start gap-3">
                  <CheckCircle2 className="w-4 h-4 shrink-0 mt-0.5" />
                  <span>If an account exists for that email, a password reset link has been sent.</span>
                </div>
              )}

              <div>
                <label htmlFor="admin-reset-email" className="block text-sm font-semibold mb-2">
                  Administrator Email
                </label>
                <div className="relative">
                  <Mail className="w-4 h-4 text-muted-foreground absolute left-4 top-1/2 -translate-y-1/2" />
                  <input
                    id="admin-reset-email"
                    type="email"
                    autoComplete="email"
                    value={email}
                    onChange={(e) => setEmail(e.target.value)}
                    placeholder="admin@example.com"
                    className="w-full pl-11 pr-4 py-3.5 rounded-2xl bg-input-background border border-border text-foreground focus:outline-none focus:ring-2 focus:ring-primary"
                    required
                  />
                </div>
              </div>

              <button
                type="submit"
                disabled={loading}
                className="w-full py-3.5 rounded-2xl bg-primary text-primary-foreground font-bold shadow-md hover:opacity-95 active:scale-[0.99] transition-all disabled:opacity-60 flex items-center justify-center gap-2"
              >
                {loading && <Loader2 className="w-4 h-4 animate-spin" />}
                Send Recovery Email
              </button>

              <button
                type="button"
                onClick={() => {
                  setForgotMode(false);
                  setError(null);
                  setResetSent(false);
                }}
                className="w-full py-2.5 text-sm font-semibold text-muted-foreground hover:text-foreground transition-colors"
              >
                Back to Administrator Sign In
              </button>
            </form>
          ) : (
            <form onSubmit={handlePasswordSubmit} className="space-y-5">
              <div>
                <label htmlFor="admin-email" className="block text-sm font-semibold mb-2">
                  Administrator Email
                </label>
                <div className="relative">
                  <Mail className="w-4 h-4 text-muted-foreground absolute left-4 top-1/2 -translate-y-1/2" />
                  <input
                    id="admin-email"
                    type="email"
                    autoComplete="email"
                    value={email}
                    onChange={(e) => setEmail(e.target.value)}
                    placeholder="admin@soundvoyage.app"
                    className="w-full pl-11 pr-4 py-3.5 rounded-2xl bg-input-background border border-border text-foreground focus:outline-none focus:ring-2 focus:ring-primary"
                    required
                  />
                </div>
              </div>

              <div>
                <div className="flex items-center justify-between mb-2">
                  <label htmlFor="admin-password" className="block text-sm font-semibold">
                    Password
                  </label>
                  <button
                    type="button"
                    onClick={() => {
                      setForgotMode(true);
                      setError(null);
                    }}
                    className="text-xs font-semibold text-primary hover:underline"
                  >
                    Forgot password?
                  </button>
                </div>
                <div className="relative">
                  <Lock className="w-4 h-4 text-muted-foreground absolute left-4 top-1/2 -translate-y-1/2" />
                  <input
                    id="admin-password"
                    type={showPassword ? 'text' : 'password'}
                    autoComplete="current-password"
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    placeholder="Enter administrator password"
                    className="w-full pl-11 pr-12 py-3.5 rounded-2xl bg-input-background border border-border text-foreground focus:outline-none focus:ring-2 focus:ring-primary"
                    required
                  />
                  <button
                    type="button"
                    onClick={() => setShowPassword((prev) => !prev)}
                    aria-label={showPassword ? 'Hide password' : 'Show password'}
                    className="absolute right-4 top-1/2 -translate-y-1/2 text-muted-foreground hover:text-foreground"
                  >
                    {showPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                  </button>
                </div>
              </div>

              <button
                type="submit"
                disabled={loading}
                className="w-full py-3.5 rounded-2xl bg-primary text-primary-foreground font-bold shadow-md hover:opacity-95 active:scale-[0.99] transition-all disabled:opacity-60 flex items-center justify-center gap-2"
              >
                {loading && <Loader2 className="w-4 h-4 animate-spin" />}
                Sign In to Admin Portal
              </button>
            </form>
          )}
        </div>
      </main>

      <footer className="w-full max-w-5xl mx-auto text-center text-xs text-muted-foreground">
        Protected by Supabase Auth, Role-Based Access Control, and Immutable Audit Logging.
      </footer>
    </div>
  );
}
