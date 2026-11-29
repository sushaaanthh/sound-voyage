import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { useNavigate } from 'react-router';
import {
  Activity,
  AlertTriangle,
  BarChart3,
  Bell,
  CheckCircle2,
  ClipboardList,
  Database,
  Gamepad2,
  HeartPulse,
  KeyRound,
  LayoutDashboard,
  Link2Off,
  Loader2,
  LogOut,
  Menu,
  RefreshCw,
  Search,
  Send,
  Settings as SettingsIcon,
  ShieldAlert,
  ShieldCheck,
  Trash2,
  UserCheck,
  UserX,
  Users,
  X,
} from 'lucide-react';
import {
  Area,
  AreaChart,
  Bar,
  BarChart,
  CartesianGrid,
  Line,
  LineChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { toast } from 'sonner';
import { supabase } from '@/lib/supabase';
import { ThemeToggle } from '@/components/common/ThemeToggle';
import LogoutConfirmModal from '@/components/ui/LogoutConfirmModal';
import { Skeleton } from '@/components/ui/skeleton';

type AdminTab =
  | 'overview'
  | 'users'
  | 'activities'
  | 'notifications'
  | 'health'
  | 'audit'
  | 'settings';

interface AdminSessionInfo {
  id: string;
  email: string;
  fullName: string;
  role: string;
  mfaEnforced: boolean;
}

interface OverviewData {
  totalProgressors: number;
  totalPractitioners: number;
  totalParents: number;
  totalRegisteredUsers: number;
  activeAccounts: number;
  inactiveAccounts: number;
  totalGameSessions: number;
  completedActivities: number;
  dailySessions: number;
  weeklySessions: number;
  monthlySessions: number;
  registrationTrends: Array<{ date: string; registrations: number }>;
  activityTrends: Array<{ date: string; sessions: number; completed: number }>;
  recentRegistrations: Array<{ id: string; role: string; is_active: boolean; created_at: string }>;
  recentAdminEvents: Array<{
    id: string;
    action_type: string;
    admin_email: string;
    target_type: string | null;
    target_id: string | null;
    status: string;
    created_at: string;
  }>;
  systemSummary?: {
    supabase: string;
    geminiConfigured: boolean;
    ttsConfigured: boolean;
    vapidConfigured: boolean;
    upstashConfigured: boolean;
    serviceRoleConfigured: boolean;
    maintenanceMode: boolean;
    pushNotificationsEnabled: boolean;
  };
}

interface AdminUserRow {
  id: string;
  role: 'progressor' | 'practitioner' | 'parent';
  name: string;
  contact_email: string | null;
  is_active: boolean;
  is_claimed: boolean | null;
  deletion_status: string;
  deactivated_reason: string | null;
  practitioner_id: string | null;
  parent_id: string | null;
  practitioner_name: string | null;
  parent_name: string | null;
  has_linking_issue: boolean;
  created_at: string;
}

interface ActivitiesData {
  summary: {
    totalSessions: number;
    completedSessions: number;
    incompleteSessions: number;
  };
  sessions: Array<{
    id: string;
    progressor_id: string;
    game_id: string;
    level: number;
    status: 'completed' | 'incomplete';
    time_taken: number | null;
    created_at: string;
  }>;
  byGame: Array<{
    game_id: string;
    total_sessions: number;
    completed_sessions: number;
    incomplete_sessions: number;
  }>;
  trends: Array<{
    date: string;
    total: number;
    completed: number;
  }>;
}

interface NotificationsData {
  totals: {
    totalEvents: number;
    totalSent: number;
    totalFailed: number;
    totalExpiredRemoved: number;
  };
  subscriptionsByRole: Array<{
    role: string;
    device_count: number;
    last_updated: string | null;
  }>;
  deliveryHistory: Array<{
    id: string;
    event_type: string;
    target_role: string;
    total_targets: number;
    sent_count: number;
    failed_count: number;
    expired_removed_count: number;
    created_at: string;
  }>;
  announcements: Array<{
    id: string;
    title: string;
    body: string;
    target_role: string;
    is_active: boolean;
    created_at: string;
  }>;
}

interface SystemHealthData {
  supabase: 'ok' | 'error';
  geminiConfigured: boolean;
  ttsConfigured: boolean;
  vapidConfigured: boolean;
  upstashConfigured: boolean;
  serviceRoleConfigured: boolean;
  metrics: {
    authFailures24h: number;
    accessDenials24h: number;
    clientErrors24h: number;
    pushFailures24h: number;
    pushExpired7d: number;
  } | null;
  externalLogDrainConnected: boolean;
  geminiUsageStatus: string;
  azureTtsUsageStatus: string;
}

interface AuditLogRow {
  id: string;
  action_type: string;
  actor: string | null;
  actor_role: string | null;
  target_type: string | null;
  target_id: string | null;
  status: string;
  metadata: Record<string, unknown> | null;
  created_at: string;
}

interface PlatformSettingsData {
  maintenance_mode: boolean;
  maintenance_message: string;
  push_notifications_enabled: boolean;
  enabled_games: string[];
  mfa_enforced: boolean;
}

const GAME_CATALOG = [
  { id: 'phoneme-pop', label: 'Phoneme Pop' },
  { id: 'position-pilot', label: 'Position Pilot' },
  { id: 'sound-trail', label: 'Sound Trail' },
  { id: 'sound-synk', label: 'Sound Synk' },
  { id: 'sound-sorter', label: 'Sound Sorter' },
];

const NAV_ITEMS: Array<{ id: AdminTab; label: string; icon: typeof LayoutDashboard }> = [
  { id: 'overview', label: 'Overview', icon: LayoutDashboard },
  { id: 'users', label: 'User Management', icon: Users },
  { id: 'activities', label: 'Progress & Activities', icon: Gamepad2 },
  { id: 'notifications', label: 'Notifications', icon: Bell },
  { id: 'health', label: 'System Health', icon: HeartPulse },
  { id: 'audit', label: 'Audit Logs', icon: ClipboardList },
  { id: 'settings', label: 'Settings', icon: SettingsIcon },
];

function formatDateTime(iso: string | null | undefined): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '—';
  return d.toLocaleString(undefined, {
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

function formatGameLabel(gameId: string): string {
  return GAME_CATALOG.find((g) => g.id === gameId)?.label || gameId;
}

export default function AdminDashboard() {
  const navigate = useNavigate();

  const [checkingSession, setCheckingSession] = useState(true);
  const [admin, setAdmin] = useState<AdminSessionInfo | null>(null);
  const [currentAal, setCurrentAal] = useState<string>('aal1');
  const [activeTab, setActiveTab] = useState<AdminTab>('overview');
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [logoutModalOpen, setLogoutModalOpen] = useState(false);

  // Module states
  const [overview, setOverview] = useState<OverviewData | null>(null);
  const [overviewLoading, setOverviewLoading] = useState(false);

  const [users, setUsers] = useState<AdminUserRow[]>([]);
  const [usersLoading, setUsersLoading] = useState(false);
  const [userRoleFilter, setUserRoleFilter] = useState('all');
  const [userStatusFilter, setUserStatusFilter] = useState('all');
  const [userSearch, setUserSearch] = useState('');

  // Status / deletion modals
  const [statusModalUser, setStatusModalUser] = useState<AdminUserRow | null>(null);
  const [statusReason, setStatusReason] = useState('');
  const [statusSubmitting, setStatusSubmitting] = useState(false);

  const [deleteModalUser, setDeleteModalUser] = useState<AdminUserRow | null>(null);
  const [deleteConfirmInput, setDeleteConfirmInput] = useState('');
  const [deleteSubmitting, setDeleteSubmitting] = useState(false);

  const [activities, setActivities] = useState<ActivitiesData | null>(null);
  const [activitiesLoading, setActivitiesLoading] = useState(false);
  const [actProgressorFilter, setActProgressorFilter] = useState('');
  const [actGameFilter, setActGameFilter] = useState('all');
  const [actFromFilter, setActFromFilter] = useState('');
  const [actToFilter, setActToFilter] = useState('');

  const [notificationsData, setNotificationsData] = useState<NotificationsData | null>(null);
  const [notificationsLoading, setNotificationsLoading] = useState(false);
  const [annTitle, setAnnTitle] = useState('');
  const [annBody, setAnnBody] = useState('');
  const [annTargetRole, setAnnTargetRole] = useState<'all' | 'practitioner' | 'parent' | 'progressor'>('all');
  const [annSending, setAnnSending] = useState(false);

  const [healthData, setHealthData] = useState<SystemHealthData | null>(null);
  const [healthLoading, setHealthLoading] = useState(false);

  const [auditLogs, setAuditLogs] = useState<AuditLogRow[]>([]);
  const [auditLoading, setAuditLoading] = useState(false);
  const [auditSource, setAuditSource] = useState<'admin' | 'security'>('admin');
  const [auditStatus, setAuditStatus] = useState<'all' | 'success' | 'denied' | 'failure'>('all');

  const [settingsData, setSettingsData] = useState<PlatformSettingsData | null>(null);
  const [settingsLoading, setSettingsLoading] = useState(false);
  const [settingsSaving, setSettingsSaving] = useState(false);
  const [mfaFactors, setMfaFactors] = useState<Array<{ id: string; status: string; friendly_name?: string }>>([]);
  const [mfaEnrollment, setMfaEnrollment] = useState<{
    factorId: string;
    qrCode: string;
    secret: string;
  } | null>(null);
  const [mfaVerifyCode, setMfaVerifyCode] = useState('');
  const [mfaBusy, setMfaBusy] = useState(false);

  const getAccessToken = useCallback(async (): Promise<string | null> => {
    const { data: { session } } = await supabase.auth.getSession();
    return session?.access_token || null;
  }, []);

  const adminFetch = useCallback(
    async <T,>(path: string, init?: RequestInit): Promise<T> => {
      const token = await getAccessToken();
      if (!token) {
        navigate('/admin', { replace: true });
        throw new Error('Authentication required');
      }

      const headers = new Headers(init?.headers || {});
      headers.set('Authorization', `Bearer ${token}`);
      if (init?.body && !headers.has('Content-Type')) {
        headers.set('Content-Type', 'application/json');
      }

      const res = await fetch(`/api/admin/${path}`, {
        ...init,
        headers,
      });

      const data = await res.json().catch(() => ({}));
      if (res.status === 401 || res.status === 403) {
        if (res.status === 401 || data?.error?.includes('MFA') || data?.error?.includes('Administrator privileges')) {
          navigate('/admin', { replace: true });
        }
        throw new Error(data?.error || 'Unauthorized');
      }
      if (!res.ok) {
        throw new Error(data?.error || `Request failed (${res.status})`);
      }
      return data as T;
    },
    [getAccessToken, navigate]
  );

  // Verify admin session & MFA assurance on mount
  useEffect(() => {
    let active = true;
    const verify = async () => {
      try {
        const token = await getAccessToken();
        if (!token) {
          if (active) navigate('/admin', { replace: true });
          return;
        }
        const res = await fetch('/api/admin/session', {
          headers: { Authorization: `Bearer ${token}` },
        });
        const data = await res.json().catch(() => ({}));
        if (!active) return;

        if (!res.ok || !data.authorized || data.mfaRequired) {
          navigate('/admin', { replace: true });
          return;
        }
        setAdmin(data.admin);
        setCurrentAal(data.aal || 'aal1');
      } catch {
        if (active) navigate('/admin', { replace: true });
      } finally {
        if (active) setCheckingSession(false);
      }
    };
    void verify();
    return () => {
      active = false;
    };
  }, [getAccessToken, navigate]);

  const loadOverview = useCallback(async () => {
    setOverviewLoading(true);
    try {
      const data = await adminFetch<OverviewData>('overview');
      setOverview(data);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Failed to load overview metrics');
    } finally {
      setOverviewLoading(false);
    }
  }, [adminFetch]);

  const loadUsers = useCallback(async () => {
    setUsersLoading(true);
    try {
      const params = new URLSearchParams({
        role: userRoleFilter,
        status: userStatusFilter,
        search: userSearch.trim(),
        limit: '150',
      });
      const data = await adminFetch<{ users: AdminUserRow[] }>(`users?${params.toString()}`);
      setUsers(data.users || []);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Failed to load user directory');
    } finally {
      setUsersLoading(false);
    }
  }, [adminFetch, userRoleFilter, userStatusFilter, userSearch]);

  const loadActivities = useCallback(async () => {
    setActivitiesLoading(true);
    try {
      const params = new URLSearchParams({
        progressorId: actProgressorFilter.trim(),
        gameId: actGameFilter,
        limit: '120',
      });
      if (actFromFilter) params.set('from', new Date(`${actFromFilter}T00:00:00Z`).toISOString());
      if (actToFilter) params.set('to', new Date(`${actToFilter}T23:59:59Z`).toISOString());
      const data = await adminFetch<ActivitiesData>(`activities?${params.toString()}`);
      setActivities(data);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Failed to load activity records');
    } finally {
      setActivitiesLoading(false);
    }
  }, [adminFetch, actProgressorFilter, actGameFilter, actFromFilter, actToFilter]);

  const loadNotifications = useCallback(async () => {
    setNotificationsLoading(true);
    try {
      const data = await adminFetch<NotificationsData>('notifications');
      setNotificationsData(data);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Failed to load notification data');
    } finally {
      setNotificationsLoading(false);
    }
  }, [adminFetch]);

  const loadHealth = useCallback(async () => {
    setHealthLoading(true);
    try {
      const data = await adminFetch<SystemHealthData>('health');
      setHealthData(data);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Failed to load system health');
    } finally {
      setHealthLoading(false);
    }
  }, [adminFetch]);

  const loadAuditLogs = useCallback(async () => {
    setAuditLoading(true);
    try {
      const params = new URLSearchParams({
        source: auditSource,
        status: auditStatus,
        limit: '120',
      });
      const data = await adminFetch<{ logs: AuditLogRow[] }>(`audit-logs?${params.toString()}`);
      setAuditLogs(data.logs || []);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Failed to load audit logs');
    } finally {
      setAuditLoading(false);
    }
  }, [adminFetch, auditSource, auditStatus]);

  const loadSettings = useCallback(async () => {
    setSettingsLoading(true);
    try {
      const [cfg, factorsRes] = await Promise.all([
        adminFetch<PlatformSettingsData>('settings'),
        supabase.auth.mfa.listFactors(),
      ]);
      setSettingsData(cfg);
      setMfaFactors(factorsRes.data?.totp || []);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Failed to load platform settings');
    } finally {
      setSettingsLoading(false);
    }
  }, [adminFetch]);

  useEffect(() => {
    if (checkingSession || !admin) return;
    if (activeTab === 'overview') void loadOverview();
    else if (activeTab === 'users') void loadUsers();
    else if (activeTab === 'activities') void loadActivities();
    else if (activeTab === 'notifications') void loadNotifications();
    else if (activeTab === 'health') void loadHealth();
    else if (activeTab === 'audit') void loadAuditLogs();
    else if (activeTab === 'settings') void loadSettings();
  }, [
    checkingSession,
    admin,
    activeTab,
    loadOverview,
    loadUsers,
    loadActivities,
    loadNotifications,
    loadHealth,
    loadAuditLogs,
    loadSettings,
  ]);

  const handleLogout = async () => {
    try {
      await adminFetch('auth-event', {
        method: 'POST',
        body: JSON.stringify({ actionType: 'admin_logout' }),
      });
    } catch {
      // Non-fatal
    }
    await supabase.auth.signOut({ scope: 'global' }).catch(() => {});
    navigate('/admin', { replace: true });
  };

  const handleAccountStatusSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (!statusModalUser) return;
    setStatusSubmitting(true);
    try {
      const nextAction = statusModalUser.is_active ? 'deactivate' : 'activate';
      await adminFetch('users', {
        method: 'PATCH',
        body: JSON.stringify({
          action: nextAction,
          role: statusModalUser.role,
          targetId: statusModalUser.id,
          reason: statusReason.trim() || undefined,
        }),
      });
      toast.success(
        nextAction === 'deactivate' ? 'Account deactivated.' : 'Account reactivated.'
      );
      setStatusModalUser(null);
      setStatusReason('');
      await loadUsers();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Status update failed');
    } finally {
      setStatusSubmitting(false);
    }
  };

  const handleDeletionAction = async (
    user: AdminUserRow,
    action: 'request' | 'approve' | 'execute',
    confirmId?: string
  ) => {
    setDeleteSubmitting(true);
    try {
      const res = await adminFetch<{ authUserDeleted?: boolean; deleted?: boolean }>('users', {
        method: 'POST',
        body: JSON.stringify({
          action,
          role: user.role,
          targetId: user.id,
          confirmId,
        }),
      });
      if (action === 'request') toast.success('Deletion request logged.');
      else if (action === 'approve') toast.success('Deletion approved. Ready for final confirmation.');
      else if (action === 'execute') {
        toast.success(
          res.authUserDeleted
            ? 'User data and authentication account permanently deleted.'
            : 'Database records deleted. Remove Supabase Auth user via Auth console if not using Service Role.'
        );
      }
      setDeleteModalUser(null);
      setDeleteConfirmInput('');
      await loadUsers();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Deletion step failed');
    } finally {
      setDeleteSubmitting(false);
    }
  };

  const handleSendAnnouncement = async (e: FormEvent) => {
    e.preventDefault();
    if (!annTitle.trim() || !annBody.trim()) {
      toast.error('Provide both an announcement title and message.');
      return;
    }
    setAnnSending(true);
    try {
      const res = await adminFetch<{
        totalTargets: number;
        sent: number;
        failed: number;
        expiredRemoved: number;
        pushEnabled: boolean;
      }>('notifications', {
        method: 'POST',
        body: JSON.stringify({
          title: annTitle.trim(),
          body: annBody.trim(),
          targetRole: annTargetRole,
        }),
      });
      if (!res.pushEnabled) {
        toast.info('Announcement saved. Live push dispatch skipped because Web Push is disabled in Settings.');
      } else {
        toast.success(
          `Announcement recorded: ${res.sent}/${res.totalTargets} pushes delivered${res.expiredRemoved ? ` (${res.expiredRemoved} expired endpoints pruned)` : ''}.`
        );
      }
      setAnnTitle('');
      setAnnBody('');
      await loadNotifications();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Failed to broadcast announcement');
    } finally {
      setAnnSending(false);
    }
  };

  const handleSaveSettings = async (e: FormEvent) => {
    e.preventDefault();
    if (!settingsData) return;
    setSettingsSaving(true);
    try {
      const updated = await adminFetch<PlatformSettingsData>('settings', {
        method: 'PATCH',
        body: JSON.stringify({
          maintenanceMode: settingsData.maintenance_mode,
          maintenanceMessage: settingsData.maintenance_message,
          pushNotificationsEnabled: settingsData.push_notifications_enabled,
          enabledGames: settingsData.enabled_games,
          mfaEnforced: settingsData.mfa_enforced,
        }),
      });
      setSettingsData(updated);
      toast.success('Platform settings saved and enforced.');
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Failed to save settings');
    } finally {
      setSettingsSaving(false);
    }
  };

  const handleEnrollMfa = async () => {
    setMfaBusy(true);
    try {
      const { data, error } = await supabase.auth.mfa.enroll({
        factorType: 'totp',
        friendlyName: `Sound Voyage Admin (${new Date().toISOString().slice(0, 10)})`,
      });
      if (error || !data?.totp) {
        toast.error(error?.message || 'Unable to start MFA setup');
        return;
      }
      setMfaEnrollment({
        factorId: data.id,
        qrCode: data.totp.qr_code,
        secret: data.totp.secret,
      });
      setMfaVerifyCode('');
    } catch {
      toast.error('Failed to initiate TOTP enrollment');
    } finally {
      setMfaBusy(false);
    }
  };

  const handleVerifyMfaEnrollment = async (e: FormEvent) => {
    e.preventDefault();
    if (!mfaEnrollment || !/^\d{6}$/.test(mfaVerifyCode.trim())) {
      toast.error('Enter the 6-digit code shown in your authenticator app.');
      return;
    }
    setMfaBusy(true);
    try {
      const { error } = await supabase.auth.mfa.challengeAndVerify({
        factorId: mfaEnrollment.factorId,
        code: mfaVerifyCode.trim(),
      });
      if (error) {
        toast.error(error.message || 'Verification failed');
        return;
      }
      await adminFetch('auth-event', {
        method: 'POST',
        body: JSON.stringify({ actionType: 'mfa_enrolled' }),
      }).catch(() => {});
      toast.success('Two-factor authentication verified and enabled.');
      setMfaEnrollment(null);
      setMfaVerifyCode('');
      setCurrentAal('aal2');
      await loadSettings();
    } catch {
      toast.error('Could not verify TOTP factor');
    } finally {
      setMfaBusy(false);
    }
  };

  const handleUnenrollFactor = async (factorId: string) => {
    setMfaBusy(true);
    try {
      const { error } = await supabase.auth.mfa.unenroll({ factorId });
      if (error) {
        toast.error(error.message || 'Unable to remove TOTP factor');
        return;
      }
      toast.success('Authenticator factor removed.');
      await loadSettings();
    } catch {
      toast.error('Failed to unenroll MFA factor');
    } finally {
      setMfaBusy(false);
    }
  };

  const toggleGameEnabled = (gameId: string) => {
    if (!settingsData) return;
    const exists = settingsData.enabled_games.includes(gameId);
    const nextGames = exists
      ? settingsData.enabled_games.filter((g) => g !== gameId)
      : [...settingsData.enabled_games, gameId];
    setSettingsData({ ...settingsData, enabled_games: nextGames });
  };

  if (checkingSession || !admin) {
    return (
      <div className="min-h-screen bg-background flex flex-col items-center justify-center gap-3 text-muted-foreground font-sans">
        <Loader2 className="w-7 h-7 animate-spin text-primary" />
        <p className="text-sm font-medium">Verifying administrator authorization...</p>
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-background text-foreground font-sans flex flex-col lg:flex-row">
      {/* Mobile header */}
      <div className="lg:hidden flex items-center justify-between px-4 py-3 bg-card border-b border-border sticky top-0 z-30">
        <div className="flex items-center gap-2.5">
          <div className="w-9 h-9 rounded-2xl bg-primary/10 text-primary flex items-center justify-center">
            <ShieldCheck className="w-5 h-5" />
          </div>
          <div>
            <p className="font-headline font-bold text-base leading-tight">Sound Voyage</p>
            <p className="text-[11px] font-semibold uppercase tracking-wider text-primary">Admin Console</p>
          </div>
        </div>
        <div className="flex items-center gap-2">
          <ThemeToggle />
          <button
            type="button"
            onClick={() => setMobileMenuOpen((prev) => !prev)}
            className="p-2.5 rounded-2xl bg-secondary border border-border"
            aria-label="Toggle admin navigation"
          >
            {mobileMenuOpen ? <X className="w-5 h-5" /> : <Menu className="w-5 h-5" />}
          </button>
        </div>
      </div>

      {/* Dedicated Admin Sidebar */}
      <aside
        className={`${
          mobileMenuOpen ? 'fixed inset-0 z-40 flex' : 'hidden'
        } lg:static lg:flex lg:w-72 lg:shrink-0 flex-col bg-sidebar border-r border-sidebar-border p-5 justify-between`}
      >
        <div>
          <div className="flex items-center justify-between mb-6 px-2">
            <div className="flex items-center gap-3">
              <div className="w-11 h-11 rounded-2xl bg-primary text-primary-foreground flex items-center justify-center shadow-sm">
                <ShieldCheck className="w-6 h-6" />
              </div>
              <div>
                <h1 className="font-headline font-bold text-lg leading-tight">Sound Voyage</h1>
                <p className="text-xs font-bold uppercase tracking-wider text-primary">Admin Portal</p>
              </div>
            </div>
            {mobileMenuOpen && (
              <button
                type="button"
                onClick={() => setMobileMenuOpen(false)}
                className="lg:hidden p-2 rounded-xl hover:bg-sidebar-accent"
              >
                <X className="w-5 h-5" />
              </button>
            )}
          </div>

          <nav className="space-y-1.5" aria-label="Admin sections">
            {NAV_ITEMS.map(({ id, label, icon: Icon }) => {
              const active = activeTab === id;
              return (
                <button
                  key={id}
                  type="button"
                  onClick={() => {
                    setActiveTab(id);
                    setMobileMenuOpen(false);
                  }}
                  className={`w-full flex items-center gap-3 px-4 py-3 rounded-2xl text-sm font-semibold transition-all ${
                    active
                      ? 'bg-primary text-primary-foreground shadow-sm'
                      : 'text-sidebar-foreground hover:bg-sidebar-accent'
                  }`}
                >
                  <Icon className="w-4 h-4 shrink-0" />
                  <span>{label}</span>
                </button>
              );
            })}
          </nav>
        </div>

        <div className="pt-6 border-t border-sidebar-border space-y-3">
          <div className="px-3 py-2.5 rounded-2xl bg-card border border-border">
            <div className="flex items-center justify-between gap-2">
              <p className="text-xs font-bold truncate">{admin.fullName || 'Administrator'}</p>
              <span className="text-[10px] font-bold uppercase px-2 py-0.5 rounded-full bg-primary/10 text-primary">
                {currentAal === 'aal2' ? 'MFA' : 'admin'}
              </span>
            </div>
            <p className="text-xs text-muted-foreground truncate mt-0.5">{admin.email}</p>
          </div>

          <div className="flex items-center gap-2">
            <div className="hidden lg:block">
              <ThemeToggle />
            </div>
            <button
              type="button"
              onClick={() => setLogoutModalOpen(true)}
              className="flex-1 flex items-center justify-center gap-2 py-3 px-4 rounded-2xl bg-destructive/10 text-destructive font-semibold text-sm hover:bg-destructive/15 transition-colors"
            >
              <LogOut className="w-4 h-4" />
              Sign Out
            </button>
          </div>
        </div>
      </aside>

      {/* Main Content */}
      <main className="flex-1 min-w-0 p-5 md:p-8 lg:p-10 max-w-7xl mx-auto w-full space-y-6">
        {/* 1. OVERVIEW */}
        {activeTab === 'overview' && (
          <section className="space-y-6">
            <div className="flex flex-wrap items-center justify-between gap-4">
              <div>
                <h2 className="text-2xl md:text-3xl font-bold font-headline">Platform Overview</h2>
                <p className="text-sm text-muted-foreground mt-1">
                  Real-time operational snapshot across Sound Voyage users, sessions, and infrastructure.
                </p>
              </div>
              <button
                type="button"
                onClick={() => void loadOverview()}
                disabled={overviewLoading}
                className="inline-flex items-center gap-2 px-4 py-2.5 rounded-2xl bg-card border border-border text-sm font-semibold hover:bg-secondary transition-colors"
              >
                <RefreshCw className={`w-4 h-4 ${overviewLoading ? 'animate-spin' : ''}`} />
                Refresh
              </button>
            </div>

            {overviewLoading && !overview ? (
              <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-4">
                {[1, 2, 3, 4].map((i) => (
                  <Skeleton key={i} className="h-32 rounded-[2rem]" />
                ))}
              </div>
            ) : overview ? (
              <>
                <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-4">
                  <div className="bg-card border border-border rounded-[2rem] p-6 shadow-sm">
                    <div className="flex items-center justify-between text-muted-foreground text-xs font-bold uppercase tracking-wider">
                      <span>Registered Users</span>
                      <Users className="w-4 h-4 text-primary" />
                    </div>
                    <p className="text-3xl font-bold font-headline mt-3">{overview.totalRegisteredUsers}</p>
                    <p className="text-xs text-muted-foreground mt-2">
                      {overview.totalProgressors} Progressors · {overview.totalPractitioners} Practitioners · {overview.totalParents} Parents
                    </p>
                  </div>

                  <div className="bg-card border border-border rounded-[2rem] p-6 shadow-sm">
                    <div className="flex items-center justify-between text-muted-foreground text-xs font-bold uppercase tracking-wider">
                      <span>Account Status</span>
                      <UserCheck className="w-4 h-4 text-emerald-500" />
                    </div>
                    <p className="text-3xl font-bold font-headline mt-3">{overview.activeAccounts}</p>
                    <p className="text-xs text-muted-foreground mt-2">
                      Active accounts · {overview.inactiveAccounts} inactive
                    </p>
                  </div>

                  <div className="bg-card border border-border rounded-[2rem] p-6 shadow-sm">
                    <div className="flex items-center justify-between text-muted-foreground text-xs font-bold uppercase tracking-wider">
                      <span>Game Sessions</span>
                      <Gamepad2 className="w-4 h-4 text-primary" />
                    </div>
                    <p className="text-3xl font-bold font-headline mt-3">{overview.totalGameSessions}</p>
                    <p className="text-xs text-muted-foreground mt-2">
                      {overview.completedActivities} completed activities overall
                    </p>
                  </div>

                  <div className="bg-card border border-border rounded-[2rem] p-6 shadow-sm">
                    <div className="flex items-center justify-between text-muted-foreground text-xs font-bold uppercase tracking-wider">
                      <span>Activity Cadence</span>
                      <Activity className="w-4 h-4 text-primary" />
                    </div>
                    <p className="text-3xl font-bold font-headline mt-3">{overview.weeklySessions}</p>
                    <p className="text-xs text-muted-foreground mt-2">
                      {overview.dailySessions} today · {overview.monthlySessions} in 30 days
                    </p>
                  </div>
                </div>

                {overview.systemSummary && (
                  <div className="bg-card border border-border rounded-[2rem] p-5 flex flex-wrap items-center justify-between gap-4">
                    <div className="flex flex-wrap items-center gap-3 text-xs font-semibold">
                      <span className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full bg-emerald-500/10 text-emerald-700 dark:text-emerald-300">
                        <CheckCircle2 className="w-3.5 h-3.5" />
                        Database Connected
                      </span>
                      <span
                        className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full ${
                          overview.systemSummary.maintenanceMode
                            ? 'bg-amber-500/15 text-amber-700 dark:text-amber-300'
                            : 'bg-secondary text-foreground'
                        }`}
                      >
                        Maintenance: {overview.systemSummary.maintenanceMode ? 'ON' : 'OFF'}
                      </span>
                      <span className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full bg-secondary text-foreground">
                        Web Push: {overview.systemSummary.pushNotificationsEnabled ? 'Enabled' : 'Disabled'}
                      </span>
                    </div>
                    <button
                      type="button"
                      onClick={() => setActiveTab('health')}
                      className="text-xs font-bold text-primary hover:underline"
                    >
                      Inspect Full System Health →
                    </button>
                  </div>
                )}

                <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
                  <div className="bg-card border border-border rounded-[2rem] p-6">
                    <h3 className="font-headline font-bold text-lg mb-4">14-Day Registration Trend</h3>
                    <div className="h-64 w-full">
                      <ResponsiveContainer width="100%" height="100%">
                        <AreaChart data={overview.registrationTrends}>
                          <CartesianGrid strokeDasharray="3 3" opacity={0.2} />
                          <XAxis dataKey="date" tick={{ fontSize: 11 }} />
                          <YAxis allowDecimals={false} tick={{ fontSize: 11 }} />
                          <Tooltip />
                          <Area
                            type="monotone"
                            dataKey="registrations"
                            stroke="#FF6347"
                            fill="#FF6347"
                            fillOpacity={0.2}
                          />
                        </AreaChart>
                      </ResponsiveContainer>
                    </div>
                  </div>

                  <div className="bg-card border border-border rounded-[2rem] p-6">
                    <h3 className="font-headline font-bold text-lg mb-4">14-Day Activity Volume</h3>
                    <div className="h-64 w-full">
                      <ResponsiveContainer width="100%" height="100%">
                        <BarChart data={overview.activityTrends}>
                          <CartesianGrid strokeDasharray="3 3" opacity={0.2} />
                          <XAxis dataKey="date" tick={{ fontSize: 11 }} />
                          <YAxis allowDecimals={false} tick={{ fontSize: 11 }} />
                          <Tooltip />
                          <Bar dataKey="sessions" name="Total Sessions" fill="#FF6347" radius={[6, 6, 0, 0]} />
                          <Bar dataKey="completed" name="Completed" fill="#22c55e" radius={[6, 6, 0, 0]} />
                        </BarChart>
                      </ResponsiveContainer>
                    </div>
                  </div>
                </div>

                <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
                  <div className="bg-card border border-border rounded-[2rem] p-6">
                    <h3 className="font-headline font-bold text-lg mb-4">Recent Registrations</h3>
                    {overview.recentRegistrations.length === 0 ? (
                      <p className="text-sm text-muted-foreground">No registrations recorded yet.</p>
                    ) : (
                      <div className="space-y-2.5">
                        {overview.recentRegistrations.map((reg) => (
                          <div
                            key={`${reg.role}-${reg.id}`}
                            className="flex items-center justify-between px-4 py-2.5 rounded-2xl bg-secondary/50 border border-border text-sm"
                          >
                            <div className="flex items-center gap-2.5 min-w-0">
                              <span className="px-2.5 py-0.5 rounded-full text-xs font-bold capitalize bg-primary/10 text-primary">
                                {reg.role}
                              </span>
                              <span className="font-mono text-xs truncate">{reg.id}</span>
                            </div>
                            <span className="text-xs text-muted-foreground shrink-0">
                              {formatDateTime(reg.created_at)}
                            </span>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>

                  <div className="bg-card border border-border rounded-[2rem] p-6">
                    <h3 className="font-headline font-bold text-lg mb-4">Recent Admin Audit Events</h3>
                    {overview.recentAdminEvents.length === 0 ? (
                      <p className="text-sm text-muted-foreground">No administrative events recorded yet.</p>
                    ) : (
                      <div className="space-y-2.5">
                        {overview.recentAdminEvents.map((evt) => (
                          <div
                            key={evt.id}
                            className="flex items-center justify-between px-4 py-2.5 rounded-2xl bg-secondary/50 border border-border text-sm"
                          >
                            <div className="min-w-0">
                              <p className="font-semibold text-xs truncate">{evt.action_type}</p>
                              <p className="text-[11px] text-muted-foreground truncate">
                                {evt.target_type ? `${evt.target_type}: ${evt.target_id || ''}` : evt.admin_email}
                              </p>
                            </div>
                            <span className="text-xs text-muted-foreground shrink-0">
                              {formatDateTime(evt.created_at)}
                            </span>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                </div>
              </>
            ) : null}
          </section>
        )}

        {/* 2. USER MANAGEMENT */}
        {activeTab === 'users' && (
          <section className="space-y-6">
            <div className="flex flex-wrap items-center justify-between gap-4">
              <div>
                <h2 className="text-2xl md:text-3xl font-bold font-headline">User & Account Management</h2>
                <p className="text-sm text-muted-foreground mt-1">
                  Inspect role relationships, verify linking integrity, activate or deactivate access, and run safe deletions.
                </p>
              </div>
              <button
                type="button"
                onClick={() => void loadUsers()}
                disabled={usersLoading}
                className="inline-flex items-center gap-2 px-4 py-2.5 rounded-2xl bg-card border border-border text-sm font-semibold hover:bg-secondary transition-colors"
              >
                <RefreshCw className={`w-4 h-4 ${usersLoading ? 'animate-spin' : ''}`} />
                Refresh
              </button>
            </div>

            <div className="bg-card border border-border rounded-[2rem] p-5 grid grid-cols-1 md:grid-cols-4 gap-3">
              <div className="md:col-span-2 relative">
                <Search className="w-4 h-4 text-muted-foreground absolute left-4 top-1/2 -translate-y-1/2" />
                <input
                  type="text"
                  value={userSearch}
                  onChange={(e) => setUserSearch(e.target.value)}
                  placeholder="Search by Progressor ID, name, or email..."
                  className="w-full pl-11 pr-4 py-2.5 rounded-2xl bg-input-background border border-border text-sm focus:outline-none focus:ring-2 focus:ring-primary"
                />
              </div>
              <select
                value={userRoleFilter}
                onChange={(e) => setUserRoleFilter(e.target.value)}
                aria-label="Filter by role"
                className="px-4 py-2.5 rounded-2xl bg-input-background border border-border text-sm font-medium focus:outline-none focus:ring-2 focus:ring-primary"
              >
                <option value="all">All Roles</option>
                <option value="progressor">Progressors</option>
                <option value="practitioner">Practitioners</option>
                <option value="parent">Parents</option>
              </select>
              <select
                value={userStatusFilter}
                onChange={(e) => setUserStatusFilter(e.target.value)}
                aria-label="Filter by status"
                className="px-4 py-2.5 rounded-2xl bg-input-background border border-border text-sm font-medium focus:outline-none focus:ring-2 focus:ring-primary"
              >
                <option value="all">All Statuses</option>
                <option value="active">Active Only</option>
                <option value="inactive">Inactive / Deactivated</option>
                <option value="deletion_requested">Deletion Workflow</option>
              </select>
            </div>

            <div className="bg-card border border-border rounded-[2rem] overflow-hidden shadow-sm">
              {usersLoading ? (
                <div className="p-6 space-y-3">
                  {[1, 2, 3, 4].map((i) => (
                    <Skeleton key={i} className="h-14 rounded-2xl" />
                  ))}
                </div>
              ) : users.length === 0 ? (
                <div className="p-10 text-center text-sm text-muted-foreground">
                  No user accounts matched the selected filters.
                </div>
              ) : (
                <div className="overflow-x-auto">
                  <table className="w-full text-left text-sm">
                    <thead className="bg-secondary/60 border-b border-border text-xs uppercase text-muted-foreground">
                      <tr>
                        <th className="py-3.5 px-5 font-bold">Account</th>
                        <th className="py-3.5 px-4 font-bold">Role</th>
                        <th className="py-3.5 px-4 font-bold">Relationships</th>
                        <th className="py-3.5 px-4 font-bold">Status</th>
                        <th className="py-3.5 px-5 font-bold text-right">Actions</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-border">
                      {users.map((u) => (
                        <tr key={`${u.role}-${u.id}`} className="hover:bg-secondary/30 transition-colors">
                          <td className="py-3.5 px-5">
                            <p className="font-semibold text-foreground">{u.name || u.id}</p>
                            <p className="text-xs text-muted-foreground font-mono truncate max-w-[240px]">
                              {u.contact_email || u.id}
                            </p>
                          </td>
                          <td className="py-3.5 px-4">
                            <span className="px-2.5 py-1 rounded-full text-xs font-bold capitalize bg-primary/10 text-primary">
                              {u.role}
                            </span>
                          </td>
                          <td className="py-3.5 px-4 text-xs">
                            {u.role === 'progressor' ? (
                              <div className="space-y-1">
                                <p>Practitioner: {u.practitioner_name || 'Unlinked'}</p>
                                <p>Parent: {u.parent_name || 'Unclaimed'}</p>
                                {u.has_linking_issue && (
                                  <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-amber-500/15 text-amber-700 dark:text-amber-300 font-semibold">
                                    <Link2Off className="w-3 h-3" />
                                    Linking issue
                                  </span>
                                )}
                              </div>
                            ) : (
                              <span className="text-muted-foreground">Created {formatDateTime(u.created_at)}</span>
                            )}
                          </td>
                          <td className="py-3.5 px-4">
                            <div className="flex flex-col gap-1 items-start">
                              <span
                                className={`px-2.5 py-0.5 rounded-full text-xs font-bold ${
                                  u.is_active
                                    ? 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300'
                                    : 'bg-destructive/15 text-destructive'
                                }`}
                              >
                                {u.is_active ? 'Active' : 'Deactivated'}
                              </span>
                              {u.deletion_status !== 'none' && (
                                <span className="px-2 py-0.5 rounded-full text-[11px] font-semibold bg-amber-500/15 text-amber-700 dark:text-amber-300 capitalize">
                                  Deletion: {u.deletion_status}
                                </span>
                              )}
                            </div>
                          </td>
                          <td className="py-3.5 px-5 text-right space-x-2 whitespace-nowrap">
                            <button
                              type="button"
                              onClick={() => {
                                setStatusModalUser(u);
                                setStatusReason(u.deactivated_reason || '');
                              }}
                              className="inline-flex items-center gap-1 px-3 py-1.5 rounded-xl bg-secondary hover:bg-secondary/80 text-xs font-semibold transition-colors"
                            >
                              {u.is_active ? <UserX className="w-3.5 h-3.5" /> : <UserCheck className="w-3.5 h-3.5" />}
                              {u.is_active ? 'Deactivate' : 'Activate'}
                            </button>
                            <button
                              type="button"
                              onClick={() => {
                                setDeleteModalUser(u);
                                setDeleteConfirmInput('');
                              }}
                              className="inline-flex items-center gap-1 px-3 py-1.5 rounded-xl bg-destructive/10 text-destructive hover:bg-destructive/20 text-xs font-semibold transition-colors"
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                              Delete
                            </button>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          </section>
        )}

        {/* 3. PROGRESS & ACTIVITIES */}
        {activeTab === 'activities' && (
          <section className="space-y-6">
            <div className="flex flex-wrap items-center justify-between gap-4">
              <div>
                <h2 className="text-2xl md:text-3xl font-bold font-headline">Progress & Activity Monitoring</h2>
                <p className="text-sm text-muted-foreground mt-1">
                  Operational activity tracking across Sound Voyage games. Clinical scoring details remain restricted to care providers.
                </p>
              </div>
              <button
                type="button"
                onClick={() => void loadActivities()}
                disabled={activitiesLoading}
                className="inline-flex items-center gap-2 px-4 py-2.5 rounded-2xl bg-card border border-border text-sm font-semibold hover:bg-secondary transition-colors"
              >
                <RefreshCw className={`w-4 h-4 ${activitiesLoading ? 'animate-spin' : ''}`} />
                Refresh
              </button>
            </div>

            <div className="bg-card border border-border rounded-[2rem] p-5 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
              <input
                type="text"
                value={actProgressorFilter}
                onChange={(e) => setActProgressorFilter(e.target.value)}
                placeholder="Filter by Progressor ID..."
                className="px-4 py-2.5 rounded-2xl bg-input-background border border-border text-sm focus:outline-none focus:ring-2 focus:ring-primary"
              />
              <select
                value={actGameFilter}
                onChange={(e) => setActGameFilter(e.target.value)}
                aria-label="Filter by game"
                className="px-4 py-2.5 rounded-2xl bg-input-background border border-border text-sm font-medium focus:outline-none focus:ring-2 focus:ring-primary"
              >
                <option value="all">All Activities</option>
                {GAME_CATALOG.map((g) => (
                  <option key={g.id} value={g.id}>
                    {g.label}
                  </option>
                ))}
              </select>
              <input
                type="date"
                value={actFromFilter}
                onChange={(e) => setActFromFilter(e.target.value)}
                aria-label="From date"
                className="px-4 py-2.5 rounded-2xl bg-input-background border border-border text-sm focus:outline-none focus:ring-2 focus:ring-primary"
              />
              <input
                type="date"
                value={actToFilter}
                onChange={(e) => setActToFilter(e.target.value)}
                aria-label="To date"
                className="px-4 py-2.5 rounded-2xl bg-input-background border border-border text-sm focus:outline-none focus:ring-2 focus:ring-primary"
              />
            </div>

            {activitiesLoading && !activities ? (
              <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
                {[1, 2, 3].map((i) => (
                  <Skeleton key={i} className="h-28 rounded-[2rem]" />
                ))}
              </div>
            ) : activities ? (
              <>
                <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
                  <div className="bg-card border border-border rounded-[2rem] p-6">
                    <p className="text-xs font-bold uppercase text-muted-foreground">Total Sessions</p>
                    <p className="text-3xl font-bold font-headline mt-2">{activities.summary.totalSessions}</p>
                  </div>
                  <div className="bg-card border border-border rounded-[2rem] p-6">
                    <p className="text-xs font-bold uppercase text-muted-foreground">Completed</p>
                    <p className="text-3xl font-bold font-headline mt-2 text-emerald-600 dark:text-emerald-400">
                      {activities.summary.completedSessions}
                    </p>
                  </div>
                  <div className="bg-card border border-border rounded-[2rem] p-6">
                    <p className="text-xs font-bold uppercase text-muted-foreground">Incomplete / Interrupted</p>
                    <p className="text-3xl font-bold font-headline mt-2 text-amber-600 dark:text-amber-400">
                      {activities.summary.incompleteSessions}
                    </p>
                  </div>
                </div>

                <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
                  <div className="bg-card border border-border rounded-[2rem] p-6">
                    <h3 className="font-headline font-bold text-lg mb-4 flex items-center gap-2">
                      <BarChart3 className="w-5 h-5 text-primary" />
                      Sessions by Game
                    </h3>
                    <div className="h-64">
                      <ResponsiveContainer width="100%" height="100%">
                        <BarChart data={activities.byGame.map((g) => ({ ...g, label: formatGameLabel(g.game_id) }))}>
                          <CartesianGrid strokeDasharray="3 3" opacity={0.2} />
                          <XAxis dataKey="label" tick={{ fontSize: 11 }} />
                          <YAxis allowDecimals={false} tick={{ fontSize: 11 }} />
                          <Tooltip />
                          <Bar dataKey="completed_sessions" name="Completed" fill="#22c55e" radius={[6, 6, 0, 0]} />
                          <Bar dataKey="incomplete_sessions" name="Incomplete" fill="#f59e0b" radius={[6, 6, 0, 0]} />
                        </BarChart>
                      </ResponsiveContainer>
                    </div>
                  </div>

                  <div className="bg-card border border-border rounded-[2rem] p-6">
                    <h3 className="font-headline font-bold text-lg mb-4">14-Day Completion Trend</h3>
                    <div className="h-64">
                      <ResponsiveContainer width="100%" height="100%">
                        <LineChart data={activities.trends}>
                          <CartesianGrid strokeDasharray="3 3" opacity={0.2} />
                          <XAxis dataKey="date" tick={{ fontSize: 11 }} />
                          <YAxis allowDecimals={false} tick={{ fontSize: 11 }} />
                          <Tooltip />
                          <Line type="monotone" dataKey="total" name="Total" stroke="#FF6347" strokeWidth={2} />
                          <Line type="monotone" dataKey="completed" name="Completed" stroke="#22c55e" strokeWidth={2} />
                        </LineChart>
                      </ResponsiveContainer>
                    </div>
                  </div>
                </div>

                <div className="bg-card border border-border rounded-[2rem] overflow-hidden">
                  <div className="overflow-x-auto">
                    <table className="w-full text-left text-sm">
                      <thead className="bg-secondary/60 border-b border-border text-xs uppercase text-muted-foreground">
                        <tr>
                          <th className="py-3.5 px-5 font-bold">Progressor ID</th>
                          <th className="py-3.5 px-4 font-bold">Activity</th>
                          <th className="py-3.5 px-4 font-bold">Level</th>
                          <th className="py-3.5 px-4 font-bold">Outcome Status</th>
                          <th className="py-3.5 px-4 font-bold">Duration</th>
                          <th className="py-3.5 px-5 font-bold">Timestamp</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-border">
                        {activities.sessions.length === 0 ? (
                          <tr>
                            <td colSpan={6} className="py-8 text-center text-muted-foreground">
                              No game sessions match the selected filters.
                            </td>
                          </tr>
                        ) : (
                          activities.sessions.map((s) => (
                            <tr key={s.id} className="hover:bg-secondary/30">
                              <td className="py-3 px-5 font-mono text-xs">{s.progressor_id}</td>
                              <td className="py-3 px-4 font-semibold">{formatGameLabel(s.game_id)}</td>
                              <td className="py-3 px-4">Level {s.level}</td>
                              <td className="py-3 px-4">
                                <span
                                  className={`px-2.5 py-0.5 rounded-full text-xs font-bold ${
                                    s.status === 'completed'
                                      ? 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300'
                                      : 'bg-amber-500/15 text-amber-700 dark:text-amber-300'
                                  }`}
                                >
                                  {s.status}
                                </span>
                              </td>
                              <td className="py-3 px-4 text-xs text-muted-foreground">
                                {typeof s.time_taken === 'number' ? `${s.time_taken}s` : '—'}
                              </td>
                              <td className="py-3 px-5 text-xs text-muted-foreground">
                                {formatDateTime(s.created_at)}
                              </td>
                            </tr>
                          ))
                        )}
                      </tbody>
                    </table>
                  </div>
                </div>
              </>
            ) : null}
          </section>
        )}

        {/* 4. NOTIFICATIONS */}
        {activeTab === 'notifications' && (
          <section className="space-y-6">
            <div className="flex flex-wrap items-center justify-between gap-4">
              <div>
                <h2 className="text-2xl md:text-3xl font-bold font-headline">Notifications & Announcements</h2>
                <p className="text-sm text-muted-foreground mt-1">
                  Monitor Web Push subscription coverage, delivery metrics, and dispatch platform-wide announcements.
                </p>
              </div>
              <button
                type="button"
                onClick={() => void loadNotifications()}
                disabled={notificationsLoading}
                className="inline-flex items-center gap-2 px-4 py-2.5 rounded-2xl bg-card border border-border text-sm font-semibold hover:bg-secondary transition-colors"
              >
                <RefreshCw className={`w-4 h-4 ${notificationsLoading ? 'animate-spin' : ''}`} />
                Refresh
              </button>
            </div>

            {notificationsData && (
              <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
                <div className="bg-card border border-border rounded-[2rem] p-5">
                  <p className="text-xs font-bold uppercase text-muted-foreground">Dispatch Events</p>
                  <p className="text-2xl font-bold font-headline mt-2">{notificationsData.totals.totalEvents}</p>
                </div>
                <div className="bg-card border border-border rounded-[2rem] p-5">
                  <p className="text-xs font-bold uppercase text-muted-foreground">Delivered</p>
                  <p className="text-2xl font-bold font-headline mt-2 text-emerald-600 dark:text-emerald-400">
                    {notificationsData.totals.totalSent}
                  </p>
                </div>
                <div className="bg-card border border-border rounded-[2rem] p-5">
                  <p className="text-xs font-bold uppercase text-muted-foreground">Failed</p>
                  <p className="text-2xl font-bold font-headline mt-2 text-destructive">
                    {notificationsData.totals.totalFailed}
                  </p>
                </div>
                <div className="bg-card border border-border rounded-[2rem] p-5">
                  <p className="text-xs font-bold uppercase text-muted-foreground">Expired Pruned</p>
                  <p className="text-2xl font-bold font-headline mt-2">{notificationsData.totals.totalExpiredRemoved}</p>
                </div>
              </div>
            )}

            <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
              <form onSubmit={handleSendAnnouncement} className="bg-card border border-border rounded-[2rem] p-6 space-y-4">
                <h3 className="font-headline font-bold text-lg flex items-center gap-2">
                  <Send className="w-5 h-5 text-primary" />
                  Send Platform Announcement
                </h3>
                <div>
                  <label htmlFor="ann-target" className="block text-xs font-bold uppercase text-muted-foreground mb-1.5">
                    Target Audience
                  </label>
                  <select
                    id="ann-target"
                    value={annTargetRole}
                    onChange={(e) => setAnnTargetRole(e.target.value as typeof annTargetRole)}
                    className="w-full px-4 py-2.5 rounded-2xl bg-input-background border border-border text-sm font-medium focus:outline-none focus:ring-2 focus:ring-primary"
                  >
                    <option value="all">All Subscribed Devices</option>
                    <option value="practitioner">Practitioners Only</option>
                    <option value="parent">Parents Only</option>
                    <option value="progressor">Progressors Only</option>
                  </select>
                </div>
                <div>
                  <label htmlFor="ann-title" className="block text-xs font-bold uppercase text-muted-foreground mb-1.5">
                    Title (max 120 chars)
                  </label>
                  <input
                    id="ann-title"
                    type="text"
                    maxLength={120}
                    value={annTitle}
                    onChange={(e) => setAnnTitle(e.target.value)}
                    placeholder="Scheduled Platform Update"
                    className="w-full px-4 py-2.5 rounded-2xl bg-input-background border border-border text-sm focus:outline-none focus:ring-2 focus:ring-primary"
                    required
                  />
                </div>
                <div>
                  <label htmlFor="ann-body" className="block text-xs font-bold uppercase text-muted-foreground mb-1.5">
                    Message Body (max 240 chars)
                  </label>
                  <textarea
                    id="ann-body"
                    rows={3}
                    maxLength={240}
                    value={annBody}
                    onChange={(e) => setAnnBody(e.target.value)}
                    placeholder="Write a concise update for subscribed Sound Voyage devices..."
                    className="w-full px-4 py-2.5 rounded-2xl bg-input-background border border-border text-sm focus:outline-none focus:ring-2 focus:ring-primary"
                    required
                  />
                </div>
                <button
                  type="submit"
                  disabled={annSending}
                  className="inline-flex items-center justify-center gap-2 px-6 py-3 rounded-2xl bg-primary text-primary-foreground font-bold text-sm shadow-sm hover:opacity-95 disabled:opacity-60"
                >
                  {annSending && <Loader2 className="w-4 h-4 animate-spin" />}
                  Broadcast Push Notification
                </button>
              </form>

              <div className="bg-card border border-border rounded-[2rem] p-6 space-y-4">
                <h3 className="font-headline font-bold text-lg">Active Push Subscriptions by Role</h3>
                {!notificationsData || notificationsData.subscriptionsByRole.length === 0 ? (
                  <p className="text-sm text-muted-foreground">No devices are currently subscribed to Web Push.</p>
                ) : (
                  <div className="space-y-3">
                    {notificationsData.subscriptionsByRole.map((sub) => (
                      <div
                        key={sub.role}
                        className="flex items-center justify-between px-4 py-3 rounded-2xl bg-secondary/50 border border-border"
                      >
                        <div>
                          <p className="font-bold text-sm capitalize">{sub.role}</p>
                          <p className="text-xs text-muted-foreground">
                            Last updated {formatDateTime(sub.last_updated)}
                          </p>
                        </div>
                        <span className="text-xl font-bold font-headline text-primary">{sub.device_count}</span>
                      </div>
                    ))}
                  </div>
                )}

                <h4 className="font-headline font-bold text-base pt-2">Recent Announcements</h4>
                {!notificationsData || notificationsData.announcements.length === 0 ? (
                  <p className="text-sm text-muted-foreground">No announcements dispatched yet.</p>
                ) : (
                  <div className="space-y-2 max-h-52 overflow-y-auto pr-1">
                    {notificationsData.announcements.map((a) => (
                      <div key={a.id} className="p-3 rounded-2xl bg-secondary/40 border border-border text-xs">
                        <div className="flex items-center justify-between font-bold">
                          <span>{a.title}</span>
                          <span className="uppercase text-[10px] text-primary">{a.target_role}</span>
                        </div>
                        <p className="text-muted-foreground mt-1">{a.body}</p>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </div>

            {notificationsData && (
              <div className="bg-card border border-border rounded-[2rem] overflow-hidden">
                <div className="px-6 py-4 border-b border-border">
                  <h3 className="font-headline font-bold text-lg">Push Delivery History</h3>
                </div>
                <div className="overflow-x-auto">
                  <table className="w-full text-left text-sm">
                    <thead className="bg-secondary/60 border-b border-border text-xs uppercase text-muted-foreground">
                      <tr>
                        <th className="py-3 px-5 font-bold">Event Type</th>
                        <th className="py-3 px-4 font-bold">Target Role</th>
                        <th className="py-3 px-4 font-bold">Targets</th>
                        <th className="py-3 px-4 font-bold">Sent</th>
                        <th className="py-3 px-4 font-bold">Failed</th>
                        <th className="py-3 px-4 font-bold">Expired Pruned</th>
                        <th className="py-3 px-5 font-bold">Timestamp</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-border">
                      {notificationsData.deliveryHistory.length === 0 ? (
                        <tr>
                          <td colSpan={7} className="py-6 text-center text-muted-foreground">
                            No push dispatch records logged yet.
                          </td>
                        </tr>
                      ) : (
                        notificationsData.deliveryHistory.map((log) => (
                          <tr key={log.id}>
                            <td className="py-3 px-5 font-semibold">{log.event_type}</td>
                            <td className="py-3 px-4 capitalize">{log.target_role}</td>
                            <td className="py-3 px-4">{log.total_targets}</td>
                            <td className="py-3 px-4 text-emerald-600 dark:text-emerald-400 font-semibold">{log.sent_count}</td>
                            <td className="py-3 px-4 text-destructive font-semibold">{log.failed_count}</td>
                            <td className="py-3 px-4">{log.expired_removed_count}</td>
                            <td className="py-3 px-5 text-xs text-muted-foreground">{formatDateTime(log.created_at)}</td>
                          </tr>
                        ))
                      )}
                    </tbody>
                  </table>
                </div>
              </div>
            )}
          </section>
        )}

        {/* 5. SYSTEM HEALTH */}
        {activeTab === 'health' && (
          <section className="space-y-6">
            <div className="flex flex-wrap items-center justify-between gap-4">
              <div>
                <h2 className="text-2xl md:text-3xl font-bold font-headline">System Health & API Monitoring</h2>
                <p className="text-sm text-muted-foreground mt-1">
                  Live dependency checks, configuration status, and database-recorded operational signals.
                </p>
              </div>
              <button
                type="button"
                onClick={() => void loadHealth()}
                disabled={healthLoading}
                className="inline-flex items-center gap-2 px-4 py-2.5 rounded-2xl bg-card border border-border text-sm font-semibold hover:bg-secondary transition-colors"
              >
                <RefreshCw className={`w-4 h-4 ${healthLoading ? 'animate-spin' : ''}`} />
                Run Health Check
              </button>
            </div>

            {healthLoading && !healthData ? (
              <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
                {[1, 2, 3].map((i) => (
                  <Skeleton key={i} className="h-32 rounded-[2rem]" />
                ))}
              </div>
            ) : healthData ? (
              <>
                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
                  {[
                    { label: 'Supabase Connectivity', ok: healthData.supabase === 'ok', detail: healthData.supabase === 'ok' ? 'Reachable' : 'Unreachable' },
                    { label: 'Gemini AI Integration', ok: healthData.geminiConfigured, detail: healthData.geminiConfigured ? 'Configured' : 'Missing GEMINI_API_KEY' },
                    { label: 'Azure Speech TTS', ok: healthData.ttsConfigured, detail: healthData.ttsConfigured ? 'Configured' : 'Missing Azure Speech keys' },
                    { label: 'Web Push (VAPID)', ok: healthData.vapidConfigured, detail: healthData.vapidConfigured ? 'Configured' : 'Missing VAPID keys' },
                    { label: 'Upstash Distributed Rate Limit', ok: healthData.upstashConfigured, detail: healthData.upstashConfigured ? 'Active' : 'Using Supabase RPC fallback' },
                    { label: 'Admin Service Role Key', ok: healthData.serviceRoleConfigured, detail: healthData.serviceRoleConfigured ? 'Configured for Auth deletion' : 'Not configured' },
                  ].map((item) => (
                    <div key={item.label} className="bg-card border border-border rounded-[2rem] p-5">
                      <div className="flex items-center justify-between">
                        <span className="text-sm font-bold">{item.label}</span>
                        <span
                          className={`w-3 h-3 rounded-full ${item.ok ? 'bg-emerald-500' : 'bg-amber-500'}`}
                        />
                      </div>
                      <p className="text-xs text-muted-foreground mt-2">{item.detail}</p>
                    </div>
                  ))}
                </div>

                {healthData.metrics && (
                  <div className="grid grid-cols-2 lg:grid-cols-5 gap-4">
                    <div className="bg-card border border-border rounded-[2rem] p-5">
                      <p className="text-xs font-bold uppercase text-muted-foreground">Auth Failures (24h)</p>
                      <p className="text-2xl font-bold font-headline mt-2">{healthData.metrics.authFailures24h}</p>
                    </div>
                    <div className="bg-card border border-border rounded-[2rem] p-5">
                      <p className="text-xs font-bold uppercase text-muted-foreground">Access Denials (24h)</p>
                      <p className="text-2xl font-bold font-headline mt-2">{healthData.metrics.accessDenials24h}</p>
                    </div>
                    <div className="bg-card border border-border rounded-[2rem] p-5">
                      <p className="text-xs font-bold uppercase text-muted-foreground">Client Errors (24h)</p>
                      <p className="text-2xl font-bold font-headline mt-2">{healthData.metrics.clientErrors24h}</p>
                    </div>
                    <div className="bg-card border border-border rounded-[2rem] p-5">
                      <p className="text-xs font-bold uppercase text-muted-foreground">Push Failures (24h)</p>
                      <p className="text-2xl font-bold font-headline mt-2">{healthData.metrics.pushFailures24h}</p>
                    </div>
                    <div className="bg-card border border-border rounded-[2rem] p-5">
                      <p className="text-xs font-bold uppercase text-muted-foreground">Expired Push (7d)</p>
                      <p className="text-2xl font-bold font-headline mt-2">{healthData.metrics.pushExpired7d}</p>
                    </div>
                  </div>
                )}

                <div className="bg-card border border-border rounded-[2rem] p-6 space-y-3">
                  <h3 className="font-headline font-bold text-base flex items-center gap-2">
                    <Database className="w-4 h-4 text-primary" />
                    Upstream Telemetry Availability
                  </h3>
                  <p className="text-xs text-muted-foreground">
                    <strong>Gemini API Usage:</strong> {healthData.geminiUsageStatus}
                  </p>
                  <p className="text-xs text-muted-foreground">
                    <strong>Azure TTS Usage:</strong> {healthData.azureTtsUsageStatus}
                  </p>
                  <p className="text-xs text-muted-foreground">
                    <strong>External Log Drain:</strong>{' '}
                    {healthData.externalLogDrainConnected ? 'Connected' : 'Not connected (metrics above are queried strictly from Supabase telemetry tables)'}
                  </p>
                </div>
              </>
            ) : null}
          </section>
        )}

        {/* 6. AUDIT LOGS */}
        {activeTab === 'audit' && (
          <section className="space-y-6">
            <div className="flex flex-wrap items-center justify-between gap-4">
              <div>
                <h2 className="text-2xl md:text-3xl font-bold font-headline">Audit Logs</h2>
                <p className="text-sm text-muted-foreground mt-1">
                  Immutable, read-only trail of administrative operations and security events.
                </p>
              </div>
              <button
                type="button"
                onClick={() => void loadAuditLogs()}
                disabled={auditLoading}
                className="inline-flex items-center gap-2 px-4 py-2.5 rounded-2xl bg-card border border-border text-sm font-semibold hover:bg-secondary transition-colors"
              >
                <RefreshCw className={`w-4 h-4 ${auditLoading ? 'animate-spin' : ''}`} />
                Refresh
              </button>
            </div>

            <div className="bg-card border border-border rounded-[2rem] p-4 flex flex-wrap items-center gap-3">
              <div className="flex rounded-2xl bg-secondary p-1">
                <button
                  type="button"
                  onClick={() => setAuditSource('admin')}
                  className={`px-4 py-1.5 rounded-xl text-xs font-bold transition-colors ${
                    auditSource === 'admin' ? 'bg-card shadow-sm text-foreground' : 'text-muted-foreground'
                  }`}
                >
                  Admin Actions
                </button>
                <button
                  type="button"
                  onClick={() => setAuditSource('security')}
                  className={`px-4 py-1.5 rounded-xl text-xs font-bold transition-colors ${
                    auditSource === 'security' ? 'bg-card shadow-sm text-foreground' : 'text-muted-foreground'
                  }`}
                >
                  Security Events
                </button>
              </div>

              <select
                value={auditStatus}
                onChange={(e) => setAuditStatus(e.target.value as typeof auditStatus)}
                aria-label="Filter log status"
                className="px-4 py-2 rounded-2xl bg-input-background border border-border text-xs font-semibold focus:outline-none focus:ring-2 focus:ring-primary"
              >
                <option value="all">All Statuses</option>
                <option value="success">Success</option>
                <option value="denied">Denied</option>
                <option value="failure">Failure</option>
              </select>
            </div>

            <div className="bg-card border border-border rounded-[2rem] overflow-hidden">
              {auditLoading ? (
                <div className="p-6 space-y-3">
                  {[1, 2, 3].map((i) => (
                    <Skeleton key={i} className="h-12 rounded-2xl" />
                  ))}
                </div>
              ) : (
                <div className="overflow-x-auto">
                  <table className="w-full text-left text-sm">
                    <thead className="bg-secondary/60 border-b border-border text-xs uppercase text-muted-foreground">
                      <tr>
                        <th className="py-3.5 px-5 font-bold">Action / Event</th>
                        <th className="py-3.5 px-4 font-bold">Actor</th>
                        <th className="py-3.5 px-4 font-bold">Target</th>
                        <th className="py-3.5 px-4 font-bold">Status</th>
                        <th className="py-3.5 px-4 font-bold">Details</th>
                        <th className="py-3.5 px-5 font-bold">Timestamp</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-border">
                      {auditLogs.length === 0 ? (
                        <tr>
                          <td colSpan={6} className="py-8 text-center text-muted-foreground">
                            No audit logs recorded for this filter.
                          </td>
                        </tr>
                      ) : (
                        auditLogs.map((log) => (
                          <tr key={log.id} className="hover:bg-secondary/30">
                            <td className="py-3 px-5 font-semibold text-xs">{log.action_type}</td>
                            <td className="py-3 px-4 text-xs">
                              <span className="font-mono">{log.actor || 'system'}</span>
                            </td>
                            <td className="py-3 px-4 text-xs text-muted-foreground">
                              {log.target_type ? `${log.target_type}:${log.target_id || ''}` : '—'}
                            </td>
                            <td className="py-3 px-4">
                              <span
                                className={`px-2.5 py-0.5 rounded-full text-xs font-bold ${
                                  log.status === 'success'
                                    ? 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300'
                                    : log.status === 'denied'
                                      ? 'bg-amber-500/15 text-amber-700 dark:text-amber-300'
                                      : 'bg-destructive/15 text-destructive'
                                }`}
                              >
                                {log.status}
                              </span>
                            </td>
                            <td className="py-3 px-4 text-xs font-mono text-muted-foreground max-w-[240px] truncate">
                              {log.metadata ? JSON.stringify(log.metadata) : '—'}
                            </td>
                            <td className="py-3 px-5 text-xs text-muted-foreground whitespace-nowrap">
                              {formatDateTime(log.created_at)}
                            </td>
                          </tr>
                        ))
                      )}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          </section>
        )}

        {/* 7. SETTINGS & MFA */}
        {activeTab === 'settings' && (
          <section className="space-y-6">
            <div>
              <h2 className="text-2xl md:text-3xl font-bold font-headline">Platform Settings & Security</h2>
              <p className="text-sm text-muted-foreground mt-1">
                Configure maintenance mode, global Web Push delivery, active games, and Two-Factor Authentication.
              </p>
            </div>

            {settingsLoading || !settingsData ? (
              <div className="space-y-4">
                <Skeleton className="h-44 rounded-[2rem]" />
                <Skeleton className="h-44 rounded-[2rem]" />
              </div>
            ) : (
              <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
                <form onSubmit={handleSaveSettings} className="bg-card border border-border rounded-[2rem] p-6 space-y-5">
                  <h3 className="font-headline font-bold text-lg">Global Operations Controls</h3>

                  <label className="flex items-start justify-between gap-4 p-4 rounded-2xl bg-secondary/50 border border-border cursor-pointer">
                    <div>
                      <p className="font-bold text-sm">Maintenance Mode</p>
                      <p className="text-xs text-muted-foreground mt-0.5">
                        Blocks game sessions, TTS, and Gemini AI requests with HTTP 503 and displays the notice below.
                      </p>
                    </div>
                    <input
                      type="checkbox"
                      checked={settingsData.maintenance_mode}
                      onChange={(e) =>
                        setSettingsData({ ...settingsData, maintenance_mode: e.target.checked })
                      }
                      className="w-5 h-5 accent-primary mt-0.5"
                    />
                  </label>

                  <div>
                    <label htmlFor="maint-msg" className="block text-xs font-bold uppercase text-muted-foreground mb-1.5">
                      Maintenance Message
                    </label>
                    <textarea
                      id="maint-msg"
                      rows={2}
                      maxLength={300}
                      value={settingsData.maintenance_message}
                      onChange={(e) =>
                        setSettingsData({ ...settingsData, maintenance_message: e.target.value })
                      }
                      className="w-full px-4 py-2.5 rounded-2xl bg-input-background border border-border text-sm focus:outline-none focus:ring-2 focus:ring-primary"
                    />
                  </div>

                  <label className="flex items-start justify-between gap-4 p-4 rounded-2xl bg-secondary/50 border border-border cursor-pointer">
                    <div>
                      <p className="font-bold text-sm">Web Push Notifications Enabled</p>
                      <p className="text-xs text-muted-foreground mt-0.5">
                        Enforces global server-side dispatch for both announcements and notification endpoints.
                      </p>
                    </div>
                    <input
                      type="checkbox"
                      checked={settingsData.push_notifications_enabled}
                      onChange={(e) =>
                        setSettingsData({
                          ...settingsData,
                          push_notifications_enabled: e.target.checked,
                        })
                      }
                      className="w-5 h-5 accent-primary mt-0.5"
                    />
                  </label>

                  <div>
                    <p className="text-xs font-bold uppercase text-muted-foreground mb-2">
                      Enabled Learning Games
                    </p>
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                      {GAME_CATALOG.map((game) => {
                        const enabled = settingsData.enabled_games.includes(game.id);
                        return (
                          <label
                            key={game.id}
                            className="flex items-center justify-between px-3.5 py-2.5 rounded-2xl bg-secondary/40 border border-border text-sm cursor-pointer"
                          >
                            <span className="font-medium">{game.label}</span>
                            <input
                              type="checkbox"
                              checked={enabled}
                              onChange={() => toggleGameEnabled(game.id)}
                              className="w-4 h-4 accent-primary"
                            />
                          </label>
                        );
                      })}
                    </div>
                  </div>

                  <label className="flex items-start justify-between gap-4 p-4 rounded-2xl bg-secondary/50 border border-border cursor-pointer">
                    <div>
                      <p className="font-bold text-sm">Enforce Admin TOTP MFA</p>
                      <p className="text-xs text-muted-foreground mt-0.5">
                        Requires `aal2` TOTP verification on Admin API calls once an authenticator factor is verified.
                      </p>
                    </div>
                    <input
                      type="checkbox"
                      checked={settingsData.mfa_enforced}
                      onChange={(e) =>
                        setSettingsData({ ...settingsData, mfa_enforced: e.target.checked })
                      }
                      className="w-5 h-5 accent-primary mt-0.5"
                    />
                  </label>

                  <button
                    type="submit"
                    disabled={settingsSaving}
                    className="inline-flex items-center justify-center gap-2 px-6 py-3 rounded-2xl bg-primary text-primary-foreground font-bold text-sm shadow-sm hover:opacity-95 disabled:opacity-60"
                  >
                    {settingsSaving && <Loader2 className="w-4 h-4 animate-spin" />}
                    Save Platform Settings
                  </button>
                </form>

                {/* MFA & Security Card */}
                <div className="space-y-6">
                  <div className="bg-card border border-border rounded-[2rem] p-6 space-y-4">
                    <h3 className="font-headline font-bold text-lg flex items-center gap-2">
                      <KeyRound className="w-5 h-5 text-primary" />
                      Administrator Two-Factor Auth (TOTP)
                    </h3>
                    <p className="text-xs text-muted-foreground">
                      Current session assurance level: <strong className="uppercase">{currentAal}</strong>. Enroll an authenticator app (Google Authenticator, Authy, 1Password) to protect admin actions.
                    </p>

                    {mfaFactors.length > 0 && (
                      <div className="space-y-2">
                        {mfaFactors.map((f) => (
                          <div
                            key={f.id}
                            className="flex items-center justify-between px-4 py-3 rounded-2xl bg-secondary/50 border border-border text-sm"
                          >
                            <div>
                              <p className="font-semibold">{f.friendly_name || 'Authenticator TOTP'}</p>
                              <p className="text-xs text-muted-foreground capitalize">Status: {f.status}</p>
                            </div>
                            <button
                              type="button"
                              disabled={mfaBusy}
                              onClick={() => void handleUnenrollFactor(f.id)}
                              className="text-xs font-semibold text-destructive hover:underline"
                            >
                              Remove
                            </button>
                          </div>
                        ))}
                      </div>
                    )}

                    {mfaEnrollment ? (
                      <form onSubmit={handleVerifyMfaEnrollment} className="p-4 rounded-2xl bg-secondary/40 border border-border space-y-4">
                        <p className="text-xs font-semibold">
                          Scan this QR code with your authenticator app, or enter the manual secret key:
                        </p>
                        {mfaEnrollment.qrCode.startsWith('data:image/') && (
                          <div className="flex justify-center p-3 bg-white rounded-2xl w-fit mx-auto">
                            <img
                              src={mfaEnrollment.qrCode}
                              alt="Administrator TOTP QR code"
                              className="w-40 h-40"
                            />
                          </div>
                        )}
                        <div className="p-2.5 rounded-xl bg-background border border-border text-xs font-mono break-all text-center">
                          {mfaEnrollment.secret}
                        </div>
                        <div className="flex gap-2">
                          <input
                            type="text"
                            inputMode="numeric"
                            maxLength={6}
                            value={mfaVerifyCode}
                            onChange={(e) => setMfaVerifyCode(e.target.value.replace(/\D/g, '').slice(0, 6))}
                            placeholder="6-digit code"
                            className="flex-1 px-4 py-2.5 rounded-xl bg-input-background border border-border text-sm text-center font-bold tracking-widest"
                            required
                          />
                          <button
                            type="submit"
                            disabled={mfaBusy}
                            className="px-4 py-2.5 rounded-xl bg-primary text-primary-foreground text-sm font-bold"
                          >
                            Verify
                          </button>
                        </div>
                        <button
                          type="button"
                          onClick={() => setMfaEnrollment(null)}
                          className="text-xs text-muted-foreground hover:underline"
                        >
                          Cancel setup
                        </button>
                      </form>
                    ) : (
                      <button
                        type="button"
                        disabled={mfaBusy}
                        onClick={() => void handleEnrollMfa()}
                        className="inline-flex items-center gap-2 px-5 py-2.5 rounded-2xl bg-secondary border border-border text-sm font-bold hover:bg-secondary/80 transition-colors"
                      >
                        <ShieldAlert className="w-4 h-4 text-primary" />
                        Set Up Authenticator TOTP
                      </button>
                    )}
                  </div>

                  <div className="bg-card border border-border rounded-[2rem] p-6 space-y-3">
                    <h3 className="font-headline font-bold text-base">Compliance & Audit Shortcut</h3>
                    <p className="text-xs text-muted-foreground">
                      Every administrative state change, user deactivation, announcement, and settings update is written immutably to `admin_audit_logs`.
                    </p>
                    <button
                      type="button"
                      onClick={() => setActiveTab('audit')}
                      className="inline-flex items-center gap-2 px-4 py-2.5 rounded-2xl bg-secondary text-sm font-semibold hover:bg-secondary/80"
                    >
                      <ClipboardList className="w-4 h-4 text-primary" />
                      Open Audit Log Viewer
                    </button>
                  </div>
                </div>
              </div>
            )}
          </section>
        )}
      </main>

      {/* Activate / Deactivate Confirmation Modal */}
      {statusModalUser && (
        <div className="fixed inset-0 z-50 bg-black/50 backdrop-blur-sm flex items-center justify-center p-4">
          <form
            onSubmit={handleAccountStatusSubmit}
            className="w-full max-w-md bg-card border border-border rounded-[2rem] p-6 space-y-4 shadow-2xl"
          >
            <h3 className="font-headline font-bold text-xl">
              {statusModalUser.is_active ? 'Deactivate Account' : 'Reactivate Account'}
            </h3>
            <p className="text-sm text-muted-foreground">
              {statusModalUser.is_active
                ? `Deactivating "${statusModalUser.name || statusModalUser.id}" immediately blocks their access via database RLS without deleting historical data.`
                : `Reactivating "${statusModalUser.name || statusModalUser.id}" restores normal access to Sound Voyage.`}
            </p>
            {statusModalUser.is_active && (
              <div>
                <label htmlFor="deactivate-reason" className="block text-xs font-bold uppercase text-muted-foreground mb-1.5">
                  Reason (optional, stored for audit)
                </label>
                <input
                  id="deactivate-reason"
                  type="text"
                  maxLength={200}
                  value={statusReason}
                  onChange={(e) => setStatusReason(e.target.value)}
                  placeholder="Administrative review or user request"
                  className="w-full px-4 py-2.5 rounded-2xl bg-input-background border border-border text-sm"
                />
              </div>
            )}
            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setStatusModalUser(null)}
                className="px-4 py-2.5 rounded-2xl bg-secondary text-sm font-semibold"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={statusSubmitting}
                className={`px-5 py-2.5 rounded-2xl text-sm font-bold text-white ${
                  statusModalUser.is_active ? 'bg-destructive' : 'bg-emerald-600'
                }`}
              >
                {statusSubmitting ? 'Saving...' : statusModalUser.is_active ? 'Confirm Deactivate' : 'Confirm Reactivate'}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Safe Deletion Workflow Modal */}
      {deleteModalUser && (
        <div className="fixed inset-0 z-50 bg-black/50 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="w-full max-w-md bg-card border border-border rounded-[2rem] p-6 space-y-4 shadow-2xl">
            <div className="flex items-start gap-3">
              <div className="p-2.5 rounded-2xl bg-destructive/10 text-destructive">
                <AlertTriangle className="w-5 h-5" />
              </div>
              <div>
                <h3 className="font-headline font-bold text-xl">Safe Account Deletion</h3>
                <p className="text-xs text-muted-foreground mt-1">
                  Role: <strong className="capitalize">{deleteModalUser.role}</strong> · Target: <strong>{deleteModalUser.name || deleteModalUser.id}</strong>
                </p>
              </div>
            </div>

            <div className="p-3.5 rounded-2xl bg-secondary/60 border border-border text-xs space-y-1.5">
              <p>
                Current status: <strong className="uppercase">{deleteModalUser.deletion_status}</strong>
              </p>
              <p className="text-muted-foreground">
                Deletion requires two-step verification (`request` → `approve` → typed ID confirmation) before deleting records.
              </p>
            </div>

            {deleteModalUser.deletion_status === 'approved' && (
              <div>
                <label htmlFor="confirm-del-id" className="block text-xs font-bold uppercase text-muted-foreground mb-1.5">
                  Type exact target ID to execute permanent deletion:
                </label>
                <p className="text-xs font-mono bg-secondary px-3 py-1.5 rounded-xl mb-2 select-all">
                  {deleteModalUser.id}
                </p>
                <input
                  id="confirm-del-id"
                  type="text"
                  value={deleteConfirmInput}
                  onChange={(e) => setDeleteConfirmInput(e.target.value)}
                  placeholder="Paste exact ID above"
                  className="w-full px-4 py-2.5 rounded-2xl bg-input-background border border-border text-sm font-mono"
                />
              </div>
            )}

            <div className="flex flex-wrap justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setDeleteModalUser(null)}
                className="px-4 py-2.5 rounded-2xl bg-secondary text-sm font-semibold"
              >
                Close
              </button>

              {deleteModalUser.deletion_status === 'none' && (
                <button
                  type="button"
                  disabled={deleteSubmitting}
                  onClick={() => void handleDeletionAction(deleteModalUser, 'request')}
                  className="px-5 py-2.5 rounded-2xl bg-amber-600 text-white text-sm font-bold"
                >
                  {deleteSubmitting ? 'Processing...' : '1. Request Deletion'}
                </button>
              )}

              {deleteModalUser.deletion_status === 'requested' && (
                <button
                  type="button"
                  disabled={deleteSubmitting}
                  onClick={() => void handleDeletionAction(deleteModalUser, 'approve')}
                  className="px-5 py-2.5 rounded-2xl bg-amber-600 text-white text-sm font-bold"
                >
                  {deleteSubmitting ? 'Processing...' : '2. Approve Deletion'}
                </button>
              )}

              {deleteModalUser.deletion_status === 'approved' && (
                <button
                  type="button"
                  disabled={deleteSubmitting || deleteConfirmInput.trim() !== deleteModalUser.id}
                  onClick={() =>
                    void handleDeletionAction(deleteModalUser, 'execute', deleteConfirmInput.trim())
                  }
                  className="px-5 py-2.5 rounded-2xl bg-destructive text-white text-sm font-bold disabled:opacity-50"
                >
                  {deleteSubmitting ? 'Deleting...' : '3. Execute Permanent Delete'}
                </button>
              )}
            </div>
          </div>
        </div>
      )}

      <LogoutConfirmModal
        isOpen={logoutModalOpen}
        onClose={() => setLogoutModalOpen(false)}
        onConfirm={handleLogout}
      />
    </div>
  );
}
