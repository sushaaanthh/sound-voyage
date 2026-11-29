import { useState, useEffect, useRef } from 'react';
import { useNavigate } from 'react-router';
import { Target, Route, Shuffle, Eye, EyeOff, X, ChevronDown } from 'lucide-react';
import { ThemeToggle } from '@/components/common/ThemeToggle';
import { useGameSession } from '@/context/GameSessionContext';
import { supabase } from '@/lib/supabase';
import { clearVoyageSessionStorage, validatePasswordStrength, isValidEmail } from '@/lib/security';
import { recordSecurityEvent, reportRuntimeError } from '@/lib/monitoring';
import { toast } from 'sonner';
import TermsOfUse from '@/components/common/TermsOfUse';

type Role = 'progressor' | 'parent' | 'practitioner';

const WAVEFORM_HEIGHTS = [
  25, 45, 30, 55, 75, 45, 65, 95, 120, 85, 100, 130, 150, 110, 125, 140, 170, 190, 140, 95,
  115, 80, 85, 65, 55, 35, 45, 25, 35, 50, 65, 90, 115, 135, 115, 100, 85, 65, 55, 45,
  35, 55, 80, 95, 115, 135, 155, 180, 145, 115, 95, 75, 55, 35, 45, 65, 85, 105, 85, 65,
  45, 35, 25
];

const IMPACT_GUIDES = [
  {
    icon: Target,
    title: 'Cognitive Transformation',
    description: 'Sound Voyage rewires how children process language, building neural pathways that strengthen their ability to decode and understand speech patterns with confidence.',
  },
  {
    icon: Shuffle,
    title: 'Vocal Empowerment',
    description: 'Through targeted phonological exercises, children develop clearer articulation, improved pronunciation, and the ability to express themselves more effectively in daily conversations.',
  },
  {
    icon: Route,
    title: 'Lasting Development',
    description: 'Our evidence-based approach creates sustainable improvements in sound awareness, reading readiness, and communication skills that benefit children throughout their academic journey.',
  },
];

export default function LandingPage() {
  const [selectedRole, setSelectedRole] = useState<Role>('progressor');
  const [progressorId, setProgressorId] = useState('');
  const [loginEmail, setLoginEmail] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [showSignUp, setShowSignUp] = useState(false);
  const [isLoginModalOpen, setIsLoginModalOpen] = useState(false);
  const [showResetPassword, setShowResetPassword] = useState(false);
  const [resetEmail, setResetEmail] = useState('');
  const [isResetLoading, setIsResetLoading] = useState(false);
  const [showPrivacy, setShowPrivacy] = useState(false);
  const [showTerms, setShowTerms] = useState(false);
  // Sign-Up states
  const [signupName, setSignupName] = useState('');
  const [signupEmail, setSignupEmail] = useState('');
  const [signupProgressorId, setSignupProgressorId] = useState('');
  const [signupPractitionerId, setSignupPractitionerId] = useState('');
  const [signupPassword, setSignupPassword] = useState('');
  const [signupChildId, setSignupChildId] = useState('');
  const [signupError, setSignupError] = useState('');
  const [signupChildAge, setSignupChildAge] = useState('');
  const [signupIsAdultCreating, setIsAdultCreating] = useState(false);
  const [signupParentEmail, setSignupParentEmail] = useState('');
  const [isAuthSubmitting, setIsAuthSubmitting] = useState(false);
  const failedLoginRef = useRef<{ count: number; lockedUntil: number }>({ count: 0, lockedUntil: 0 });

  const navigate = useNavigate();
  const { updateSession, resetSession } = useGameSession();

  // Check for active session on mount
  useEffect(() => {
    let active = true;

    async function checkSession() {
      try {
        const { data: { session } } = await supabase.auth.getSession();

        if (!session) {
          return;
        }

        // Verify token validity with Supabase Auth server
        const { data: { user }, error: userError } = await supabase.auth.getUser();
        if (userError || !user) {
          await supabase.auth.signOut({ scope: 'local' });
          resetSession();
          return;
        }

        // Execute parallel check to determine role
        const [practitionerRes, parentRes, progressorRes] = await Promise.all([
          supabase.from('practitioners').select('id').eq('auth_user_id', user.id).maybeSingle(),
          supabase.from('parents').select('id').eq('id', user.id).maybeSingle(),
          supabase.from('progressors').select('*').eq('auth_user_id', user.id).maybeSingle()
        ]);

        if (!active) return;

        if (practitionerRes.data) {
          navigate('/practitioner');
        } else if (parentRes.data) {
          navigate('/parent');
        } else if (progressorRes.data) {
          const profile = progressorRes.data;
          updateSession(
            profile.id,
            profile.name || '',
            profile.completed_levels || [],
            profile.assigned_levels || [],
            profile.earned_badges || []
          );
          navigate(`/progressor/${profile.id}`);
        } else {
          // Active session exists but has no matching database profile. Sign out to reset state.
          await supabase.auth.signOut({ scope: 'local' });
          resetSession();
        }
      } catch (err) {
        console.error('Error checking active session:', err);
      }
    }

    checkSession();

    return () => {
      active = false;
    };
  }, [navigate, updateSession, resetSession]);

  // Clear signup error on role change
  useEffect(() => {
    setSignupError('');
  }, [selectedRole]);

  const handleLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    if (isAuthSubmitting) return;

    const now = Date.now();
    let storedLockUntil = 0;
    try {
      storedLockUntil = Number(sessionStorage.getItem('voyage_auth_cooldown') || '0');
    } catch {
      storedLockUntil = 0;
    }
    const effectiveLockUntil = Math.max(failedLoginRef.current.lockedUntil, storedLockUntil);
    if (effectiveLockUntil > now) {
      const waitSeconds = Math.ceil((effectiveLockUntil - now) / 1000);
      toast.error(`Too many login attempts. Please wait ${waitSeconds} seconds and try again.`);
      return;
    }

    const recordFailedAttempt = () => {
      const nextCount = failedLoginRef.current.count + 1;
      const lockedUntil = nextCount >= 5 ? Date.now() + 30_000 : 0;
      failedLoginRef.current = {
        count: nextCount,
        lockedUntil,
      };
      if (lockedUntil > 0) {
        try {
          sessionStorage.setItem('voyage_auth_cooldown', String(lockedUntil));
        } catch {
          // Ignore storage restrictions
        }
      }
    };

    const clearFailedAttempts = () => {
      failedLoginRef.current = { count: 0, lockedUntil: 0 };
      try {
        sessionStorage.removeItem('voyage_auth_cooldown');
      } catch {
        // Ignore storage restrictions
      }
    };

    setIsAuthSubmitting(true);
    try {
      if (selectedRole === 'parent' || selectedRole === 'practitioner') {
        if (!loginEmail || !isValidEmail(loginEmail)) {
          toast.error('Email Address is required.');
          return;
        }

        const { data: authData, error: authError } = await supabase.auth.signInWithPassword({
          email: loginEmail.trim(),
          password: password,
        });

        if (authError || !authData.user) {
          recordFailedAttempt();
          recordSecurityEvent('auth_login_failure', 'failure', { targetType: selectedRole });
          toast.error(authError?.message || 'Login failed. Please check your credentials.');
          return;
        }

        if (selectedRole === 'practitioner') {
          // Verify practitioner role by querying practitioners table
          const { data: practitionerData } = await supabase
            .from('practitioners')
            .select('*')
            .eq('auth_user_id', authData.user.id)
            .maybeSingle();

          if (!practitionerData) {
            recordFailedAttempt();
            recordSecurityEvent('access_denied', 'denied', { targetType: 'practitioner' });
            toast.error('Access denied: Practitioner profile not found.');
            await supabase.auth.signOut({ scope: 'local' });
            clearVoyageSessionStorage();
            return;
          }

          clearFailedAttempts();
          recordSecurityEvent('auth_login_success', 'success', { targetType: 'practitioner', targetId: practitionerData.id });
          toast.success('Successfully logged in as Practitioner');
          navigate('/practitioner');
        } else {
          // Verify parent role by querying parents table
          const { data: parentData } = await supabase
            .from('parents')
            .select('*')
            .eq('id', authData.user.id)
            .maybeSingle();

          if (!parentData) {
            recordFailedAttempt();
            recordSecurityEvent('access_denied', 'denied', { targetType: 'parent' });
            toast.error('Access denied: Parent profile not found.');
            await supabase.auth.signOut({ scope: 'local' });
            clearVoyageSessionStorage();
            return;
          }

          clearFailedAttempts();
          recordSecurityEvent('auth_login_success', 'success', { targetType: 'parent' });
          toast.success('Successfully logged in as Parent');
          navigate('/parent');
        }
      } else {
        // Progressor role: Reconstruct the proxy email from progressorId
        if (!progressorId) {
          toast.error('Progressor ID is required.');
          return;
        }

        const cleanId = progressorId.trim().replace(/\s+/g, '').toLowerCase();
        const proxyEmail = `${cleanId}@student.soundvoyage.local`;

        const { data: authData, error: authError } = await supabase.auth.signInWithPassword({
          email: proxyEmail,
          password: password,
        });

        if (authError || !authData.user) {
          recordFailedAttempt();
          recordSecurityEvent('auth_login_failure', 'failure', { targetType: 'progressor' });
          toast.error(authError?.message || 'Login failed. Please check your credentials.');
          return;
        }

        // Verify progressor profile exists in the database
        const { data: progressorProfile } = await supabase
          .from('progressors')
          .select('*')
          .eq('auth_user_id', authData.user.id)
          .maybeSingle();

        if (!progressorProfile) {
          recordFailedAttempt();
          recordSecurityEvent('access_denied', 'denied', { targetType: 'progressor' });
          toast.error('User profile not found in database.');
          await supabase.auth.signOut({ scope: 'local' });
          clearVoyageSessionStorage();
          return;
        }

        clearFailedAttempts();
        recordSecurityEvent('auth_login_success', 'success', { targetType: 'progressor', targetId: progressorProfile.id });
        updateSession(
          progressorProfile.id,
          progressorProfile.name || '',
          progressorProfile.completed_levels || [],
          progressorProfile.assigned_levels || [],
          progressorProfile.earned_badges || []
        );

        toast.success('Successfully logged in as Progressor');
        navigate(`/progressor/${progressorProfile.id}`);
      }
    } catch (err) {
      console.error('Login error', err);
      toast.error('An unexpected error occurred during login.');
    } finally {
      setIsAuthSubmitting(false);
    }
  };

  const handleSignUp = async (e: React.FormEvent) => {
    e.preventDefault();
    if (isAuthSubmitting) return;

    if (!signupName.trim()) {
      toast.error('Full Name is required.');
      return;
    }

    if (!isValidEmail(signupEmail)) {
      toast.error('Please enter a valid email address.');
      return;
    }

    const passwordError = validatePasswordStrength(signupPassword);
    if (passwordError) {
      setSignupError(passwordError);
      toast.error(passwordError);
      return;
    }

    setIsAuthSubmitting(true);
    try {
      // Isolated Practitioner Signup logic branch
      if (selectedRole === 'practitioner') {
        if (!signupPractitionerId.trim()) {
          const errMsg = 'Practitioner ID is required.';
          setSignupError(errMsg);
          toast.error(errMsg);
          return;
        }

        try {
          // Step 1: Sign up in Supabase Auth
          const { data: authData, error: authError } = await supabase.auth.signUp({
            email: signupEmail.trim(),
            password: signupPassword,
            options: {
              data: {
                name: signupName.trim(),
              }
            }
          });

          if (authError || !authData.user) {
            let msg = authError?.message || 'Failed to create account.';
            if (msg.toLowerCase().includes('already') || msg.toLowerCase().includes('in use') || msg.toLowerCase().includes('exists')) {
              msg = 'This email is already in use. Please log in or use a different email.';
            }
            toast.error(msg);
            return;
          }

          if (authData.user.identities?.length === 0) {
            toast.error('This email is already in use. Please log in or use a different email.');
            return;
          }

          // Step 2: Insert profile into practitioners table
          const { error: dbError } = await supabase.from('practitioners').insert([{
            id: signupPractitionerId.trim(),
            name: signupName.trim(),
            email: signupEmail.trim(),
            auth_user_id: authData.user.id
          }]);

          if (dbError) {
            recordSecurityEvent('auth_signup_failure', 'failure', { targetType: 'practitioner' });
            await supabase.auth.signOut({ scope: 'local' });
            clearVoyageSessionStorage();
            toast.error('Database profile insertion failed: ' + dbError.message);
            return;
          }

          recordSecurityEvent('auth_signup_success', 'success', { targetType: 'practitioner', targetId: signupPractitionerId.trim() });
          toast.success('Practitioner account created!');
          setIsLoginModalOpen(false);
          setShowSignUp(false);
          setSignupError('');

          // Clear fields
          setSignupName('');
          setSignupEmail('');
          setSignupProgressorId('');
          setSignupPassword('');
          setSignupChildAge('');
          setIsAdultCreating(false);
          setSignupParentEmail('');

          // Route to PractitionerDashboard
          navigate('/practitioner');
        } catch (err: any) {
          console.error('Practitioner signup error:', err);
          toast.error('An unexpected error occurred during practitioner registration: ' + (err.message || err));
        }
        return;
      }

      // Isolated Parent Signup logic branch
      if (selectedRole === 'parent') {
        try {
          // Step 1: Sign up in Supabase Auth
          const { data: authData, error: authError } = await supabase.auth.signUp({
            email: signupEmail.trim(),
            password: signupPassword,
            options: {
              data: {
                name: signupName.trim(),
              }
            }
          });

          if (authError || !authData.user) {
            let msg = authError?.message || 'Failed to create account.';
            if (msg.toLowerCase().includes('already') || msg.toLowerCase().includes('in use') || msg.toLowerCase().includes('exists')) {
              msg = 'This email is already in use. Please log in or use a different email.';
            }
            toast.error(msg);
            return;
          }

          if (authData.user.identities?.length === 0) {
            toast.error('This email is already in use. Please log in or use a different email.');
            return;
          }

          // Step 2: Insert profile into parents table
          const { error: dbError } = await supabase.from('parents').insert([{
            id: authData.user.id,
            name: signupName.trim(),
            email: signupEmail.trim()
          }]);

          if (dbError) {
            recordSecurityEvent('auth_signup_failure', 'failure', { targetType: 'parent' });
            await supabase.auth.signOut({ scope: 'local' });
            clearVoyageSessionStorage();
            toast.error('Database profile insertion failed: ' + dbError.message);
            return;
          }

          recordSecurityEvent('auth_signup_success', 'success', { targetType: 'parent' });

          // Step 3: Verified auto-link child Progressor via atomic RPC (optional)
          if (signupChildId.trim()) {
            const childId = signupChildId.trim();
            try {
              const { error: linkError } = await supabase.rpc('link_child_to_parent', {
                p_progressor_id: childId,
              });

              if (linkError) {
                console.error('Failed to auto-link child Progressor on parent signup:', linkError.message);
                toast.warning('Account created, but could not link child ID. You can link manually from the dashboard.');
              } else {
                toast.success('Child account successfully linked!');
              }
            } catch (linkErr) {
              console.error('Failed to auto-link child Progressor on parent signup:', linkErr);
              toast.warning('Account created, but could not link child ID. You can link manually from the dashboard.');
            }
          }

          toast.success('Parent account successfully created!');
          setShowSignUp(false);
          setSignupError('');

          // Clear fields
          setSignupName('');
          setSignupEmail('');
          setSignupPassword('');
          setSignupChildId('');

          navigate('/parent');
        } catch (err: any) {
          console.error('Parent signup error:', err);
          toast.error('An unexpected error occurred during parent registration: ' + (err.message || err));
        }
        return;
      }

      // Validate role-specific IDs for progressor registration
      if (selectedRole === 'progressor') {
        const trimmedProgressorId = signupProgressorId.trim();
        if (!trimmedProgressorId) {
          const errMsg = 'Progressor ID is required.';
          setSignupError(errMsg);
          toast.error(errMsg);
          return;
        }

        if (!signupIsAdultCreating) {
          const errMsg = 'You must confirm you are a parent, guardian, or clinician creating this account for a child.';
          setSignupError(errMsg);
          toast.error(errMsg);
          return;
        }

        const childAge = parseInt(signupChildAge, 10);
        if (isNaN(childAge) || childAge <= 0 || childAge > 120) {
          const errMsg = 'Please enter a valid age for the child.';
          setSignupError(errMsg);
          toast.error(errMsg);
          return;
        }

        if (childAge < 13 && !signupParentEmail.trim()) {
          const errMsg = 'Children under 13 require a parent or guardian email for COPPA compliance.';
          setSignupError(errMsg);
          toast.error(errMsg);
          return;
        }

        if (childAge < 13 && !isValidEmail(signupParentEmail)) {
          const errMsg = 'Please enter a valid parent or guardian email address.';
          setSignupError(errMsg);
          toast.error(errMsg);
          return;
        }

        try {
          // 1. Check Progressor ID availability via narrowly scoped RPC (returns booleans only, no PII)
          const { data: availability, error: availabilityError } = await supabase.rpc(
            'check_progressor_id_availability',
            { p_id: trimmedProgressorId }
          );

          // 2. If it does not exist, show error: "Invalid ID. Please check with your Practitioner."
          if (availabilityError || !availability?.exists) {
            const errMsg = 'Invalid ID. Please check with your Practitioner.';
            setSignupError(errMsg);
            toast.error(errMsg);
            return;
          }

          // 3. If it exists and is already claimed, show error: "This ID is already registered."
          if (availability.is_claimed) {
            const errMsg = 'This ID is already registered.';
            setSignupError(errMsg);
            toast.error(errMsg);
            return;
          }
        } catch (err) {
          console.error('Validation error', err);
          toast.error('An unexpected error occurred during validation.');
          return;
        }
      }

      // Core Sign-up process for progressor
      try {
        const trimmedProgressorId = signupProgressorId.trim();
        let emailToRegister = signupEmail.trim();
        if (selectedRole === 'progressor') {
          const cleanId = trimmedProgressorId.replace(/\s+/g, '').toLowerCase();
          emailToRegister = `${cleanId}@student.soundvoyage.local`;
        }

        const { data: signUpData, error: signUpError } = await supabase.auth.signUp({
          email: emailToRegister,
          password: signupPassword,
          options: {
            data: {
              name: signupName.trim(),
            }
          }
        });

        if (signUpError || !signUpData.user) {
          let msg = signUpError?.message || 'Failed to create account.';
          if (msg.toLowerCase().includes('already') || msg.toLowerCase().includes('in use') || msg.toLowerCase().includes('exists')) {
            msg = 'This email is already in use. Please log in or use a different email.';
          }
          toast.error(msg);
          return;
        }

        if (signUpData.user.identities?.length === 0) {
          toast.error('This email is already in use. Please log in or use a different email.');
          return;
        }

        if (selectedRole === 'progressor') {
          // Atomically claim Progressor ID in database to prevent concurrent double-claiming and mass assignment
          const { error: claimError } = await supabase.rpc('claim_progressor_id', {
            p_id: trimmedProgressorId,
            p_name: signupName.trim(),
            p_assigned_email: signupEmail.trim(),
            p_age: parseInt(signupChildAge, 10) || 0,
            p_parent_email: signupParentEmail.trim() || null,
          });

          if (claimError) {
            recordSecurityEvent('auth_signup_failure', 'failure', { targetType: 'progressor', targetId: trimmedProgressorId });
            await supabase.auth.signOut({ scope: 'local' });
            clearVoyageSessionStorage();
            toast.error('Account created, but failed to link profile: ' + claimError.message);
            return;
          }

          recordSecurityEvent('auth_signup_success', 'success', { targetType: 'progressor', targetId: trimmedProgressorId });
          await supabase.auth.signOut({ scope: 'local' });
          clearVoyageSessionStorage();

          toast.success('Account successfully created. Please log in.');
          setShowSignUp(false);
          setSignupError('');

          // Clear fields
          setSignupName('');
          setSignupEmail('');
          setSignupProgressorId('');
          setSignupPassword('');
          setSignupChildAge('');
          setIsAdultCreating(false);
          setSignupParentEmail('');
        } else {
          toast.success('Account successfully created. Please log in.');
          setShowSignUp(false);
          setSignupError('');

          setSignupName('');
          setSignupEmail('');
          setSignupPassword('');
        }
      } catch (err) {
        console.error('Sign-up error', err);
        toast.error('An unexpected error occurred during registration.');
      }
    } finally {
      setIsAuthSubmitting(false);
    }
  };

  const handleResetPasswordSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmedEmail = resetEmail.trim();
    if (!trimmedEmail || !isValidEmail(trimmedEmail)) {
      toast.error('Please enter a valid email address.');
      return;
    }

    // Never send recovery emails to non-deliverable student proxy domains; return a generic response to prevent enumeration
    if (trimmedEmail.toLowerCase().endsWith('@student.soundvoyage.local')) {
      toast.success('If an account exists, a reset link has been sent to your email.');
      setResetEmail('');
      setShowResetPassword(false);
      setIsLoginModalOpen(false);
      return;
    }

    const origin = window.location.origin;
    const isSafeOrigin =
      origin.startsWith('https://') ||
      /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/i.test(origin);
    if (!isSafeOrigin) {
      toast.error('Password recovery is unavailable from this origin.');
      return;
    }
    const redirectUrl = new URL('/update-password', origin).toString();

    setIsResetLoading(true);
    try {
      const { error } = await supabase.auth.resetPasswordForEmail(trimmedEmail, {
        redirectTo: redirectUrl,
      });

      if (error) {
        reportRuntimeError('LandingPage.resetPassword', error, 'auth_error');
        if (error.status === 429) {
          toast.error('Too many reset requests. Please try again later.');
          return;
        }
      }

      recordSecurityEvent('password_recovery_requested', 'success');
      toast.success('If an account exists, a reset link has been sent to your email.');
      setResetEmail('');
      setShowResetPassword(false);
      setIsLoginModalOpen(false);
    } catch (err) {
      console.error('Password reset error:', err);
      toast.error('An unexpected error occurred during password reset.');
    } finally {
      setIsResetLoading(false);
    }
  };

  return (
    <div className="min-h-screen w-full bg-gradient-to-br from-background via-background to-secondary/30 relative overflow-x-hidden">
      {/* Mesh gradient background effect */}
      <div className="fixed inset-0 pointer-events-none bg-[radial-gradient(circle_at_50%_50%,rgba(255,99,71,0.1),transparent_50%)]" />
      <div className="fixed inset-0 pointer-events-none bg-[radial-gradient(circle_at_80%_20%,rgba(255,99,71,0.15),transparent_50%)]" />

      {/* Theme toggle */}
      <div className="absolute top-8 right-8 z-50">
        <ThemeToggle />
      </div>

      {/* Centered Hero Section */}
      <section className="relative min-h-[100dvh] w-full flex flex-col items-center justify-center px-6 py-20 text-center overflow-hidden">
        {/* Waveform background backdrop */}
        <div className="absolute inset-x-0 top-1/2 -translate-y-1/2 flex items-center justify-center opacity-[0.08] dark:opacity-[0.05] pointer-events-none select-none z-0 overflow-hidden">
          <div className="flex items-center gap-1 md:gap-1.5 w-full max-w-[90rem] justify-between px-4 md:px-8">
            {WAVEFORM_HEIGHTS.map((height, i) => (
              <div
                key={i}
                className="w-1 bg-primary rounded-full transition-all duration-300"
                style={{ height: `${height}px` }}
              />
            ))}
          </div>
        </div>

        <div className="relative z-10 w-full max-w-6xl mx-auto flex flex-col items-center">
          <h1 className="hero-blur-in text-[clamp(4rem,9vw,7.5rem)] leading-none font-black tracking-tight text-foreground mb-4 uppercase">
            Sound Voyage
          </h1>
          <p className="hero-fade-in hero-fade-subtitle text-base md:text-xl font-bold text-primary tracking-[0.2em] uppercase mb-4">
            Cognitive Assessment App
          </p>
          <p className="hero-fade-in hero-fade-description text-lg md:text-xl text-foreground/80 max-w-2xl mx-auto mb-8 md:mb-10 leading-relaxed">
            Evidence-based programs that help children build stronger language processing, clearer communication, and lifelong confidence.
          </p>

          {/* Primary actions */}
          <div className="hero-fade-in hero-fade-actions flex flex-col sm:flex-row gap-4 justify-center items-center z-10 relative">
            <button
              onClick={() => {
                setSignupError('');
                setShowSignUp(true);
                setShowResetPassword(false);
                setIsLoginModalOpen(true);
              }}
              className="px-8 py-3.5 rounded-[2rem] bg-primary text-primary-foreground font-semibold shadow-lg hover:shadow-xl hover:scale-105 active:scale-95 transition-all duration-300 text-base cursor-pointer"
            >
              Get Started
            </button>
            <button
              onClick={() => {
                setShowSignUp(false);
                setShowResetPassword(false);
                setIsLoginModalOpen(true);
              }}
              className="px-8 py-3.5 rounded-[2rem] bg-secondary hover:bg-secondary/80 text-foreground font-semibold rounded-full border border-border/50 shadow-md hover:shadow-lg hover:scale-105 active:scale-95 transition-all duration-300 text-base cursor-pointer"
            >
              Log in
            </button>
          </div>
        </div>

        {/* Know More scroll cue - anchored at bottom center */}
        <div className="absolute bottom-4 left-1/2 -translate-x-1/2">
          <button
            type="button"
            onClick={() => document.getElementById('features')?.scrollIntoView({ behavior: 'smooth' })}
            className="hero-fade-in hero-fade-scroll flex flex-col items-center gap-1 text-xs md:text-sm text-foreground/60 hover:text-foreground transition-colors cursor-pointer"
            aria-label="Know more"
          >
            <span>Know More</span>
            <ChevronDown className="hero-chevron w-5 h-5" aria-hidden="true" />
          </button>
        </div>
      </section>

      {/* Features List (Impact Guides Grid) */}
      <section id="features" className="relative z-10 w-full py-20 md:py-24 px-6 scroll-mt-0">
        <div className="w-full max-w-6xl mx-auto">
          <div className="grid grid-cols-1 md:grid-cols-3 gap-8">
            {IMPACT_GUIDES.map((guide, index) => {
              const Icon = guide.icon;
              return (
                <div
                  key={guide.title}
                  className="bg-card rounded-3xl p-8 border border-border shadow-lg hover:shadow-2xl transition-all duration-500 hover:scale-105 animate-in fade-in slide-in-from-bottom-4"
                  style={{ animationDelay: `${index * 150}ms` }}
                >
                  <div className="w-16 h-16 rounded-2xl bg-primary/10 flex items-center justify-center mb-6 mx-auto">
                    <Icon className="w-9 h-9 text-primary" />
                  </div>
                  <h3 className="mb-4 text-xl font-bold tracking-tight text-center">{guide.title}</h3>
                  <p className="text-foreground/80 leading-relaxed text-center text-sm md:text-base">{guide.description}</p>
                </div>
              );
            })}
          </div>
        </div>
      </section>

      <div className="relative z-10 w-full max-w-6xl mx-auto px-6">
        {/* Footer */}
        <footer className="mt-12 pb-8 text-center flex flex-col items-center justify-center gap-3 text-sm text-muted-foreground border-t border-border/20 pt-8 w-full">
          <div className="flex items-center gap-3 font-poppins">
            <button
              onClick={() => setShowTerms(true)}
              className="hover:text-foreground transition-colors underline decoration-dotted underline-offset-4 cursor-pointer"
            >
              Terms of Use
            </button>
            <span className="text-muted-foreground/30">|</span>
            <button
              onClick={() => setShowPrivacy(true)}
              className="hover:text-foreground transition-colors underline decoration-dotted underline-offset-4 cursor-pointer"
            >
              Privacy Policy
            </button>
          </div>
          <p className="text-xs text-muted-foreground/80 font-poppins">© Samvidh Psych Services</p>
        </footer>
      </div>

      {/* Auth Modal (Login / Sign-up) */}
      {isLoginModalOpen && (
        <div className="fixed inset-0 bg-black/60 backdrop-blur-sm flex items-center justify-center z-50 p-4 animate-in fade-in">
          <div className="bg-card rounded-[2rem] p-8 max-w-md w-full shadow-2xl border border-border animate-in zoom-in duration-300 relative max-h-[90vh] overflow-y-auto">
            {/* Close button */}
            <button
              onClick={() => setIsLoginModalOpen(false)}
              className="absolute top-6 right-6 p-2 hover:bg-secondary rounded-[1rem] hover:scale-110 active:scale-95 transition-all duration-300 cursor-pointer"
              aria-label="Close auth modal"
            >
              <X className="w-5 h-5 text-muted-foreground hover:text-foreground" />
            </button>

            {showResetPassword ? (
              <div>
                <h2 className="text-2xl font-bold mb-6 text-center">Reset Password</h2>
                <form onSubmit={handleResetPasswordSubmit} className="space-y-5">
                  <div className="text-left">
                    <label htmlFor="resetEmail" className="block mb-1 text-sm font-medium text-foreground">
                      Email Address
                    </label>
                    <input
                      id="resetEmail"
                      type="email"
                      required
                      value={resetEmail}
                      onChange={(e) => setResetEmail(e.target.value)}
                      placeholder="Enter your email"
                      className="w-full px-5 py-3 rounded-[1.5rem] bg-input-background border border-border text-foreground placeholder-muted-foreground focus:outline-none focus:ring-2 focus:ring-primary transition-all text-sm"
                      disabled={isResetLoading}
                    />
                  </div>

                  <button
                    type="submit"
                    disabled={isResetLoading}
                    className="w-full mt-2 px-6 py-3.5 rounded-[2rem] bg-primary text-primary-foreground font-semibold shadow-lg hover:shadow-xl hover:scale-[1.02] active:scale-95 transition-all duration-300 text-sm cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed"
                  >
                    {isResetLoading ? 'Sending...' : 'Send Reset Link'}
                  </button>

                  <div className="text-center pt-2">
                    <button
                      type="button"
                      onClick={() => {
                        setShowResetPassword(false);
                      }}
                      className="text-xs text-muted-foreground hover:text-primary transition-all cursor-pointer bg-transparent border-0"
                    >
                      Back to Login
                    </button>
                  </div>
                </form>
              </div>
            ) : showSignUp ? (
              // Sign Up Form
              <div>
                <h2 className="text-2xl font-bold mb-6 text-center">Create Your Account</h2>
                <form onSubmit={handleSignUp} className="space-y-4">
                  {/* Role Selection */}
                  <div>
                    <label className="block mb-2 text-sm font-semibold text-foreground">I am a...</label>
                    <div className="relative flex rounded-[2rem] bg-secondary p-1">
                      <div
                        className="absolute top-1 bottom-1 bg-primary rounded-[1.5rem] shadow-md transition-all duration-300 ease-in-out"
                        style={{
                          width: 'calc(33.333% - 0.25rem)',
                          left: selectedRole === 'progressor' ? '0.25rem' : selectedRole === 'parent' ? 'calc(33.333% + 0.08rem)' : 'calc(66.666% - 0.08rem)',
                        }}
                      />
                      {(['progressor', 'parent', 'practitioner'] as Role[]).map((role) => (
                        <button
                          key={role}
                          type="button"
                          onClick={() => setSelectedRole(role)}
                          className={`flex-1 py-2 text-sm rounded-[1.5rem] transition-all duration-300 capitalize relative z-10 cursor-pointer ${selectedRole === role
                            ? 'text-primary-foreground font-semibold'
                            : 'text-foreground/60 hover:text-foreground'
                            }`}
                        >
                          {role}
                        </button>
                      ))}
                    </div>
                  </div>

                  {/* Name Field */}
                  <div className="text-left">
                    <label htmlFor="signup-name" className="block mb-1 text-sm font-medium text-foreground">
                      Full Name
                    </label>
                    <input
                      id="signup-name"
                      type="text"
                      required
                      value={signupName}
                      onChange={(e) => setSignupName(e.target.value)}
                      placeholder="Enter your full name"
                      className="w-full px-5 py-3 rounded-[1.5rem] bg-input-background border border-border text-foreground placeholder-muted-foreground focus:outline-none focus:ring-2 focus:ring-primary transition-all text-sm"
                    />
                  </div>

                  {/* Email Field */}
                  <div className="text-left">
                    <label htmlFor="signup-email" className="block mb-1 text-sm font-medium text-foreground">
                      Email Address
                    </label>
                    <input
                      id="signup-email"
                      type="email"
                      required
                      value={signupEmail}
                      onChange={(e) => setSignupEmail(e.target.value)}
                      placeholder="Enter your email"
                      className="w-full px-5 py-3 rounded-[1.5rem] bg-input-background border border-border text-foreground placeholder-muted-foreground focus:outline-none focus:ring-2 focus:ring-primary transition-all text-sm"
                    />
                  </div>

                  {/* ID Field (conditional) */}
                  {selectedRole === 'progressor' ? (
                    <div className="text-left">
                      <label htmlFor="signup-progressor-id" className="block mb-1 text-sm font-medium text-foreground">
                        Progressor ID
                      </label>
                      <input
                        id="signup-progressor-id"
                        type="text"
                        required
                        value={signupProgressorId}
                        onChange={(e) => {
                          setSignupProgressorId(e.target.value);
                          if (signupError) setSignupError('');
                        }}
                        placeholder="Enter Progressor ID (e.g. E001)"
                        className={`w-full px-5 py-3 rounded-[1.5rem] bg-input-background border ${signupError ? 'border-red-500 focus:ring-red-500' : 'border-border focus:ring-primary'
                          } text-foreground placeholder-muted-foreground focus:outline-none focus:ring-2 transition-all text-sm`}
                      />
                      {signupError && (
                        <p className="text-red-500 text-xs mt-1 pl-2">{signupError}</p>
                      )}
                    </div>
                  ) : selectedRole === 'practitioner' ? (
                    <div className="text-left">
                      <label htmlFor="signup-practitioner-id" className="block mb-1 text-sm font-medium text-foreground">
                        Practitioner ID
                      </label>
                      <input
                        id="signup-practitioner-id"
                        type="text"
                        required
                        value={signupPractitionerId}
                        onChange={(e) => {
                          setSignupPractitionerId(e.target.value);
                          if (signupError) setSignupError('');
                        }}
                        placeholder="Enter your Practitioner ID"
                        className={`w-full px-5 py-3 rounded-[1.5rem] bg-input-background border ${signupError ? 'border-red-500 focus:ring-red-500' : 'border-border focus:ring-primary'
                          } text-foreground placeholder-muted-foreground focus:outline-none focus:ring-2 transition-all text-sm`}
                      />
                      {signupError && (
                        <p className="text-red-500 text-xs mt-1 pl-2">{signupError}</p>
                      )}
                    </div>
                  ) : selectedRole === 'parent' ? (
                    <div className="text-left">
                      <label htmlFor="signup-child-id" className="block mb-1 text-sm font-medium text-foreground">
                        Child's Progressor ID (if available)
                      </label>
                      <input
                        id="signup-child-id"
                        type="text"
                        value={signupChildId}
                        onChange={(e) => setSignupChildId(e.target.value)}
                        placeholder="Enter Progressor ID (optional)"
                        className="w-full px-5 py-3 rounded-[1.5rem] bg-input-background border border-border text-foreground placeholder-muted-foreground focus:outline-none focus:ring-2 focus:ring-primary transition-all text-sm"
                      />
                    </div>
                  ) : null}

                  {selectedRole === 'progressor' && (
                    <div className="text-left space-y-3">
                      <div>
                        <label htmlFor="signup-child-age" className="block mb-1 text-sm font-medium text-foreground">
                          Child's Age
                        </label>
                        <input
                          id="signup-child-age"
                          type="number"
                          required
                          min="1"
                          max="120"
                          value={signupChildAge}
                          onChange={(e) => setSignupChildAge(e.target.value)}
                          placeholder="Enter child's age"
                          className="w-full px-5 py-3 rounded-[1.5rem] bg-input-background border border-border text-foreground placeholder-muted-foreground focus:outline-none focus:ring-2 focus:ring-primary transition-all text-sm"
                        />
                      </div>
                      <div className="flex items-start gap-2">
                        <input
                          id="signup-is-adult"
                          type="checkbox"
                          required
                          checked={signupIsAdultCreating}
                          onChange={(e) => setIsAdultCreating(e.target.checked)}
                          className="mt-1 w-4 h-4 rounded border-border text-primary focus:ring-primary"
                        />
                        <label htmlFor="signup-is-adult" className="text-xs text-foreground/80 leading-tight">
                          I confirm I am a parent, guardian, or clinician creating this account for a child. I understand that children cannot create accounts independently.
                        </label>
                      </div>
                      {parseInt(signupChildAge, 10) < 13 && (
                        <div>
                          <label htmlFor="signup-parent-email" className="block mb-1 text-sm font-medium text-foreground">
                            Parent or Guardian Email (required for children under 13)
                          </label>
                          <input
                            id="signup-parent-email"
                            type="email"
                            required={parseInt(signupChildAge, 10) < 13}
                            value={signupParentEmail}
                            onChange={(e) => setSignupParentEmail(e.target.value)}
                            placeholder="Enter parent or guardian email"
                            className="w-full px-5 py-3 rounded-[1.5rem] bg-input-background border border-border text-foreground placeholder-muted-foreground focus:outline-none focus:ring-2 focus:ring-primary transition-all text-sm"
                          />
                        </div>
                      )}
                    </div>
                  )}

                  {/* Password Field */}
                  <div className="text-left">
                    <label htmlFor="signup-password" className="block mb-1 text-sm font-medium text-foreground">
                      Password
                    </label>
                    <div className="relative">
                      <input
                        id="signup-password"
                        type={showPassword ? 'text' : 'password'}
                        required
                        value={signupPassword}
                        onChange={(e) => setSignupPassword(e.target.value)}
                        placeholder="Create a password"
                        className="w-full px-5 py-3 pr-12 rounded-[1.5rem] bg-input-background border border-border text-foreground placeholder-muted-foreground focus:outline-none focus:ring-2 focus:ring-primary transition-all text-sm"
                      />
                      <button
                        type="button"
                        onClick={() => setShowPassword(!showPassword)}
                        className="absolute right-3 top-1/2 -translate-y-1/2 p-2 hover:bg-secondary rounded-lg transition-all cursor-pointer"
                      >
                        {showPassword ? (
                          <EyeOff className="w-4 h-4 text-muted-foreground" />
                        ) : (
                          <Eye className="w-4 h-4 text-muted-foreground" />
                        )}
                      </button>
                    </div>
                  </div>

                  {/* Sign Up Button */}
                  <button
                    type="submit"
                    className="w-full mt-4 px-6 py-3.5 rounded-[2rem] bg-primary text-primary-foreground font-semibold shadow-lg hover:shadow-xl hover:scale-105 active:scale-95 transition-all duration-300 text-sm cursor-pointer"
                  >
                    Create Account
                  </button>

                  {/* Back to Login */}
                  <div className="text-center pt-2">
                    <button
                      type="button"
                      onClick={() => {
                        setSignupError('');
                        setShowSignUp(false);
                      }}
                      className="text-xs text-muted-foreground hover:text-primary transition-all cursor-pointer bg-transparent border-0"
                    >
                      Already have an account? Login
                    </button>
                  </div>
                </form>
              </div>
            ) : (
              // Login Form
              <div>
                <h2 className="text-2xl font-bold mb-6 text-center">Log In</h2>
                <form onSubmit={handleLogin} className="space-y-5">
                  {/* Role Switcher */}
                  <div>
                    <label className="block mb-2 text-sm font-semibold text-foreground">I am a...</label>
                    <div className="relative flex rounded-[2rem] bg-secondary p-1">
                      <div
                        className="absolute top-1 bottom-1 bg-primary rounded-[1.5rem] shadow-md transition-all duration-300 ease-in-out"
                        style={{
                          width: 'calc(33.333% - 0.25rem)',
                          left: selectedRole === 'progressor' ? '0.25rem' : selectedRole === 'parent' ? 'calc(33.333% + 0.08rem)' : 'calc(66.666% - 0.08rem)',
                        }}
                      />
                      {(['progressor', 'parent', 'practitioner'] as Role[]).map((role) => (
                        <button
                          key={role}
                          type="button"
                          onClick={() => setSelectedRole(role)}
                          className={`flex-1 py-2 text-sm rounded-[1.5rem] transition-all duration-300 capitalize relative z-10 cursor-pointer ${selectedRole === role
                            ? 'text-primary-foreground font-semibold'
                            : 'text-foreground/60 hover:text-foreground'
                            }`}
                        >
                          {role}
                        </button>
                      ))}
                    </div>
                  </div>

                  {/* Login Form Fields */}
                  {selectedRole === 'progressor' ? (
                    <div className="text-left">
                      <label htmlFor="progressorId" className="block mb-1 text-sm font-medium text-foreground">
                        Progressor ID
                      </label>
                      <input
                        id="progressorId"
                        type="text"
                        value={progressorId}
                        onChange={(e) => setProgressorId(e.target.value)}
                        placeholder="Enter your ID"
                        className="w-full px-5 py-3 rounded-[1.5rem] bg-input-background border border-border text-foreground placeholder-muted-foreground focus:outline-none focus:ring-2 focus:ring-primary transition-all text-sm"
                      />
                    </div>
                  ) : (
                    <div className="text-left">
                      <label htmlFor="loginEmail" className="block mb-1 text-sm font-medium text-foreground">
                        Email Address
                      </label>
                      <input
                        id="loginEmail"
                        type="email"
                        value={loginEmail}
                        onChange={(e) => setLoginEmail(e.target.value)}
                        placeholder="Enter your email"
                        className="w-full px-5 py-3 rounded-[1.5rem] bg-input-background border border-border text-foreground placeholder-muted-foreground focus:outline-none focus:ring-2 focus:ring-primary transition-all text-sm"
                      />
                    </div>
                  )}

                  <div className="text-left">
                    <label htmlFor="password" className="block mb-1 text-sm font-medium text-foreground">
                      Password
                    </label>
                    <div className="relative">
                      <input
                        id="password"
                        type={showPassword ? 'text' : 'password'}
                        value={password}
                        onChange={(e) => setPassword(e.target.value)}
                        placeholder="Enter your password"
                        className="w-full px-5 py-3 pr-12 rounded-[1.5rem] bg-input-background border border-border text-foreground placeholder-muted-foreground focus:outline-none focus:ring-2 focus:ring-primary transition-all text-sm"
                      />
                      <button
                        type="button"
                        onClick={() => setShowPassword(!showPassword)}
                        className="absolute right-3 top-1/2 -translate-y-1/2 p-2 hover:bg-secondary rounded-lg transition-all cursor-pointer"
                        aria-label="Toggle password visibility"
                      >
                        {showPassword ? (
                          <EyeOff className="w-4 h-4 text-muted-foreground" />
                        ) : (
                          <Eye className="w-4 h-4 text-muted-foreground" />
                        )}
                      </button>
                    </div>
                    <button
                      type="button"
                      onClick={() => {
                        setShowResetPassword(true);
                      }}
                      className="text-xs text-muted-foreground hover:text-primary mt-1.5 inline-block transition-all cursor-pointer bg-transparent border-0"
                    >
                      Forgot Password?
                    </button>
                  </div>

                  <button
                    type="submit"
                    className="w-full mt-2 px-6 py-3.5 rounded-[2rem] bg-primary text-primary-foreground font-semibold shadow-lg hover:shadow-xl hover:scale-[1.02] active:scale-95 transition-all duration-300 text-sm cursor-pointer"
                  >
                    Login
                  </button>

                  {/* Sign Up Link */}
                  <div className="text-center pt-2">
                    <button
                      type="button"
                      onClick={() => {
                        setSignupError('');
                        setShowSignUp(true);
                      }}
                      className="text-xs text-primary hover:underline transition-all cursor-pointer bg-transparent border-0"
                    >
                      New User? Sign Up
                    </button>
                  </div>

                  {/* Quick Links */}
                  <div className="text-xs text-muted-foreground space-y-1.5 pt-3 border-t border-border/40">
                    {selectedRole !== 'practitioner' && (
                      <button
                        type="button"
                        onClick={() => setSelectedRole('practitioner')}
                        className="block w-full text-center hover:text-primary transition-colors cursor-pointer bg-transparent border-0"
                      >
                        Are you a Practitioner? Click here
                      </button>
                    )}
                    {selectedRole !== 'parent' && (
                      <button
                        type="button"
                        onClick={() => setSelectedRole('parent')}
                        className="block w-full text-center hover:text-primary transition-colors cursor-pointer bg-transparent border-0"
                      >
                        Are you a Parent? Click here
                      </button>
                    )}
                  </div>
                </form>
              </div>
            )}
          </div>
        </div>
      )}



      {/* Privacy Policy Modal */}
      {showPrivacy && (
        <div className="fixed inset-0 bg-black/60 backdrop-blur-sm flex items-center justify-center z-50 p-6 animate-in fade-in">
          <div className="bg-card rounded-[2rem] p-8 max-w-lg w-full shadow-2xl border border-border animate-in zoom-in duration-300 text-left">
            <div className="flex items-center justify-between mb-6">
              <h2 className="text-2xl font-bold">Privacy Policy</h2>
              <button
                onClick={() => setShowPrivacy(false)}
                className="p-2 hover:bg-secondary rounded-[1rem] hover:scale-110 active:scale-95 transition-all duration-300 cursor-pointer"
                aria-label="Close Privacy Policy"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="space-y-6 text-sm md:text-base text-foreground/90 overflow-y-auto max-h-[60vh] pr-2">
              <div className="space-y-4">
                <div className="bg-secondary/40 p-5 rounded-2xl border border-border/50">
                  <h3 className="font-semibold text-primary mb-2 flex items-center gap-2 text-base">
                    <span className="flex items-center justify-center w-6 h-6 rounded-full bg-primary/10 text-xs text-primary font-bold">1</span>
                    Data Collection
                  </h3>
                  <p className="text-sm opacity-90 pl-8">
                    Sound Voyage operates as a secure clinical utility. We do not use tracking cookies or external background data-harvesting scripts.
                  </p>
                </div>

                <div className="bg-secondary/40 p-5 rounded-2xl border border-border/50">
                  <h3 className="font-semibold text-primary mb-2 flex items-center gap-2 text-base">
                    <span className="flex items-center justify-center w-6 h-6 rounded-full bg-primary/10 text-xs text-primary font-bold">2</span>
                    Children's Privacy (COPPA)
                  </h3>
                  <p className="text-sm opacity-90 pl-8">
                    Children under 13 may not create accounts independently. Progressor account creation requires confirmation from a parent, guardian, or clinician, and collection of the child's age. For children under 13, a parent or guardian email is collected. We do not store PII from under-13 signup attempts that fail our verification checks.
                  </p>
                </div>

                <div className="bg-secondary/40 p-5 rounded-2xl border border-border/50">
                  <h3 className="font-semibold text-primary mb-2 flex items-center gap-2 text-base">
                    <span className="flex items-center justify-center w-6 h-6 rounded-full bg-primary/10 text-xs text-primary font-bold">2</span>
                    Clinical Consent
                  </h3>
                  <p className="text-sm opacity-90 pl-8">
                    All personal information and medical history required for therapy are collected exclusively within the physical clinic via written consent.
                  </p>
                </div>

                <div className="bg-secondary/40 p-5 rounded-2xl border border-border/50">
                  <h3 className="font-semibold text-primary mb-2 flex items-center gap-2 text-base">
                    <span className="flex items-center justify-center w-6 h-6 rounded-full bg-primary/10 text-xs text-primary font-bold">3</span>
                    Account Authentication
                  </h3>
                  <p className="text-sm opacity-90 pl-8">
                    We securely store only your email address, an encrypted password hash, and the practitioner-assigned ID to authenticate your session.
                  </p>
                </div>

                <div className="bg-secondary/40 p-5 rounded-2xl border border-border/50">
                  <h3 className="font-semibold text-primary mb-2 flex items-center gap-2 text-base">
                    <span className="flex items-center justify-center w-6 h-6 rounded-full bg-primary/10 text-xs text-primary font-bold">4</span>
                    Third-Party Sharing
                  </h3>
                  <p className="text-sm opacity-90 pl-8">
                    We do not sell, trade, or transfer any user data to external marketing agencies or unauthorized third parties.
                  </p>
                </div>
              </div>

              <div className="pt-4 flex justify-end">
                <button
                  onClick={() => setShowPrivacy(false)}
                  className="px-8 py-3 rounded-full bg-primary text-primary-foreground shadow-md hover:shadow-lg hover:scale-105 active:scale-95 transition-all duration-300 font-semibold cursor-pointer"
                >
                  Close
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      <TermsOfUse isOpen={showTerms} onClose={() => setShowTerms(false)} />
    </div>
  );
}
