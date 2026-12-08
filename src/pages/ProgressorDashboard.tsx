import { useState, useEffect, useRef } from 'react';
import { useParams, useNavigate, useLocation } from 'react-router';
import { LogOut, Lock, Target, Map as MapIcon, Route, Shuffle, PackageSearch, LucideIcon, Bell, User, Award, X } from 'lucide-react';
import { ThemeToggle } from '@/components/common/ThemeToggle';
import {
  isLevelUnlockedForProgressor,
  clearVoyageSessionStorage,
  isSafeAvatarUrl,
  isValidGameId,
  getCanonicalRouteGameId,
  hasLevelKey,
} from '@/lib/security';
import {
  buildProgressorNotifications,
  fetchRemoteNotificationState,
  getCanonicalBadgeKey,
  getGameDisplayName,
  getUnreadNotificationCount,
  getUnseenBadgeIds,
  markAllBadgesViewed,
  markAllNotificationsRead,
  markNotificationRead,
  mergeNotificationStates,
  readStoredNotificationState,
  saveRemoteNotificationState,
  writeStoredNotificationState,
  type PersistedNotificationState,
  type ProgressorNotification,
} from '@/lib/notifications';
import { useGameSession } from '@/context/GameSessionContext';
import { supabase } from '@/lib/supabase';
import { recordSecurityEvent } from '@/lib/monitoring';
import { syncExistingPushSubscription } from '@/lib/pushNotifications';
import { toast } from 'sonner';
import LogoutConfirmModal from '@/components/ui/LogoutConfirmModal';
import ProfileModal from '@/components/ui/ProfileModal';
import { Tooltip, TooltipTrigger, TooltipContent } from '@/components/ui/tooltip';

interface Game {
  id: string;
  name: string;
  icon: LucideIcon;
  description: string;
  color: string;
}

const GAMES: Game[] = [
  {
    id: 'sound-pop',
    name: 'Sound Pop',
    icon: Target,
    description: 'Identify words with target sounds',
    color: 'from-red-400 to-pink-500',
  },
  {
    id: 'sound-pilot',
    name: 'Sound Pilot',
    icon: MapIcon,
    description: 'Find where sounds appear in words',
    color: 'from-blue-400 to-indigo-500',
  },
  {
    id: 'sound-trail',
    name: 'Sound Trail',
    icon: Route,
    description: 'Discover changed phoneme positions',
    color: 'from-green-400 to-emerald-500',
  },
  {
    id: 'sound-sync',
    name: 'Sound Sync',
    icon: Shuffle,
    description: 'Match pairs of similar sounds',
    color: 'from-yellow-400 to-orange-500',
  },
  {
    id: 'sound-sorter',
    name: 'Sound Sorter',
    icon: PackageSearch,
    description: 'Arrange phonemes in correct order',
    color: 'from-purple-400 to-violet-500',
  },
];

export default function ProgressorDashboard() {
  const { progressorId: routeProgressorId, gameId: routeGameId } = useParams();
  const navigate = useNavigate();
  const location = useLocation();
  const { completedLevels, assignedLevels, earnedBadges, progressorId: contextProgressorId, setProgressor, updateSession } = useGameSession();

  const [isVerifying, setIsVerifying] = useState(true);
  const [verifiedProgressorId, setVerifiedProgressorId] = useState<string | null>(null);
  const progressorId = routeProgressorId || verifiedProgressorId || contextProgressorId || '';

  // Secure Route Guard & IDOR Prevention
  useEffect(() => {
    const checkOwnership = async () => {
      setIsVerifying(true);
      try {
        const { data: { user }, error: authError } = await supabase.auth.getUser();
        if (authError || !user) {
          clearVoyageSessionStorage();
          toast.error('Authentication required. Please log in again.');
          navigate('/');
          return;
        }

        const { data: trueProfile, error: profileError } = await supabase
          .from('progressors')
          .select('id')
          .eq('auth_user_id', user.id)
          .maybeSingle();

        if (profileError || !trueProfile) {
          recordSecurityEvent('access_denied', 'denied', { targetType: 'progressor_dashboard' });
          await supabase.auth.signOut({ scope: 'local' });
          clearVoyageSessionStorage();
          toast.error('Access denied: Profile not found or unauthorized.');
          navigate('/');
          return;
        }

        if (routeProgressorId && routeProgressorId !== trueProfile.id) {
          recordSecurityEvent('access_denied', 'denied', { targetType: 'progressor_idor', targetId: routeProgressorId });
          toast.error('Access denied: You do not have permission to view this dashboard.');
          // Redirect the user to their own authorized URL
          navigate(`/progressor/${trueProfile.id}`, { replace: true });
          return;
        }

        if (routeGameId) {
          if (routeGameId === 'phoneme-pop') {
            navigate('/sound-pop/levels', { replace: true });
            return;
          }
          if (routeGameId === 'position-pilot') {
            navigate('/sound-pilot/levels', { replace: true });
            return;
          }
          if (routeGameId === 'sound-synk') {
            navigate('/sound-sync/levels', { replace: true });
            return;
          }
          if (!GAMES.some((g) => g.id === routeGameId)) {
            navigate(`/progressor/${trueProfile.id}`, { replace: true });
            return;
          }
        }

        setVerifiedProgressorId(trueProfile.id);
        setIsVerifying(false);
      } catch (err) {
        console.error('IDOR check error:', err);
        navigate('/');
      }
    };

    checkOwnership();
  }, [routeProgressorId, routeGameId, navigate]);

  const safeCompletedLevels = Array.isArray(completedLevels) ? completedLevels : [];
  const safeAssignedLevels = Array.isArray(assignedLevels) ? assignedLevels : [];
  const safeEarnedBadges = Array.isArray(earnedBadges) ? earnedBadges : [];

  const [notificationState, setNotificationState] = useState<PersistedNotificationState>({
    readKeys: [],
    viewedBadgeIds: [],
  });

  useEffect(() => {
    if (!progressorId) return;
    let isCancelled = false;

    const localState = readStoredNotificationState(progressorId);
    setNotificationState(localState);

    fetchRemoteNotificationState(supabase, progressorId).then((remoteState) => {
      if (isCancelled) return;
      const merged = mergeNotificationStates(localState, remoteState);
      setNotificationState((prev) => {
        const finalMerged = mergeNotificationStates(prev, merged);
        writeStoredNotificationState(progressorId, finalMerged);
        return finalMerged;
      });
    });

    return () => {
      isCancelled = true;
    };
  }, [progressorId]);

  const unseenBadgeIds = getUnseenBadgeIds(safeEarnedBadges, notificationState.viewedBadgeIds);
  const hasUnseenBadges = unseenBadgeIds.length > 0;

  const [selectedGame, setSelectedGame] = useState<string | null>(() => {
    const initial = routeGameId || location.state?.selectedGame || null;
    return initial ? getCanonicalRouteGameId(initial) : null;
  });

  const [showLogoutModal, setShowLogoutModal] = useState(false);
  const [isProfileModalOpen, setIsProfileModalOpen] = useState(false);
  const [userData, setUserData] = useState<{ id: string; name: string; age?: number; email?: string; avatar_url: string | null } | null>(null);

  const handleLogoutConfirm = async () => {
    setShowLogoutModal(false);
    try {
      recordSecurityEvent('auth_logout', 'success', { targetType: 'progressor' });
      await supabase.auth.signOut({ scope: 'global' });
      clearVoyageSessionStorage();
      toast.success('Logged out successfully');
      navigate('/');
    } catch (err) {
      console.error('Logout error:', err);
      clearVoyageSessionStorage();
      toast.error('An error occurred during logout.');
      navigate('/');
    }
  };

  const [showNotifications, setShowNotifications] = useState(false);
  const [showBadges, setShowBadges] = useState(false);

  const popoverRef = useRef<HTMLDivElement>(null);
  const badgePopoverRef = useRef<HTMLDivElement>(null);

  const notifications = buildProgressorNotifications({
    assignedLevels: safeAssignedLevels,
    earnedBadges: safeEarnedBadges,
    readKeys: notificationState.readKeys,
  });
  const unreadCount = getUnreadNotificationCount(notifications);
  const hasUnread = unreadCount > 0;

  const persistNotificationState = (nextState: PersistedNotificationState) => {
    if (!progressorId) return;
    writeStoredNotificationState(progressorId, nextState);
    void saveRemoteNotificationState(supabase, progressorId, nextState);
  };

  const markAllRead = () => {
    if (!progressorId) return;
    setNotificationState((prev) => {
      const updated = markAllNotificationsRead(prev, notifications);
      persistNotificationState(updated);
      return updated;
    });
  };

  const markBadgesViewed = () => {
    if (!progressorId || safeEarnedBadges.length === 0) return;
    setNotificationState((prev) => {
      const updated = markAllBadgesViewed(prev, safeEarnedBadges);
      persistNotificationState(updated);
      return updated;
    });
  };

  useEffect(() => {
    function handleClickOutside(event: MouseEvent) {
      if (popoverRef.current && !popoverRef.current.contains(event.target as Node)) {
        setShowNotifications(false);
      }
      if (badgePopoverRef.current && !badgePopoverRef.current.contains(event.target as Node)) {
        setShowBadges(false);
      }
    }
    function handleKeyDown(event: KeyboardEvent) {
      if (event.key === 'Escape') {
        setShowNotifications(false);
        setShowBadges(false);
      }
    }
    document.addEventListener("mousedown", handleClickOutside);
    document.addEventListener("keydown", handleKeyDown);
    return () => {
      document.removeEventListener("mousedown", handleClickOutside);
      document.removeEventListener("keydown", handleKeyDown);
    };
  }, []);

  // Set the active progressor in context and fetch/subscribe to the DB only after ownership verification
  useEffect(() => {
    if (isVerifying || !progressorId) return;

    setProgressor(progressorId);
    void syncExistingPushSubscription();

    const fetchLatestData = async () => {
      try {
        const { data, error } = await supabase
          .from('progressors')
          .select('id, name, age, assigned_email, completed_levels, assigned_levels, avatar_url, earned_badges')
          .eq('id', progressorId)
          .maybeSingle();

        if (data && !error) {
          updateSession(
            progressorId,
            data.name || '',
            data.completed_levels || [],
            data.assigned_levels || [],
            data.earned_badges || []
          );
          setUserData({
            id: data.id,
            name: data.name || '',
            age: data.age || 0,
            email: data.assigned_email || '',
            avatar_url: data.avatar_url || null,
          });
        }
      } catch (err) {
        console.error('Error fetching latest progressor data:', err);
      }
    };

    fetchLatestData();

    // Set up a real-time subscription to the progressor's database record
    const subscription = supabase
      .channel(`progressor-updates-${progressorId}`)
      .on(
        'postgres_changes',
        {
          event: 'UPDATE',
          schema: 'public',
          table: 'progressors',
          filter: `id=eq.${progressorId}`,
        },
        (payload) => {
          const newData = payload.new as {
            id: string;
            name?: string;
            age?: number;
            assigned_email?: string;
            completed_levels?: any[];
            assigned_levels?: any[];
            avatar_url?: string | null;
            earned_badges?: any[];
          };
          updateSession(
            progressorId,
            newData.name || '',
            newData.completed_levels || [],
            newData.assigned_levels || [],
            newData.earned_badges || []
          );
          setUserData({
            id: newData.id,
            name: newData.name || '',
            age: newData.age || 0,
            email: newData.assigned_email || '',
            avatar_url: newData.avatar_url || null,
          });
        }
      )
      .subscribe();

    return () => {
      subscription.unsubscribe();
    };
  }, [isVerifying, progressorId, setProgressor, updateSession]);

  // Sync selectedGame with URL /:gameId/levels or navigation state
  useEffect(() => {
    if (routeGameId && GAMES.some((g) => g.id === routeGameId)) {
      setSelectedGame(routeGameId);
    } else if (location.state?.selectedGame) {
      setSelectedGame(getCanonicalRouteGameId(location.state.selectedGame));
    } else if (!routeGameId) {
      setSelectedGame(null);
    }
  }, [routeGameId, location.state]);

  const isLevelUnlocked = (gameId: string, levelNum: number) => {
    return isLevelUnlockedForProgressor(gameId, levelNum, safeCompletedLevels, safeAssignedLevels);
  };

  const handleLevelClick = (gameId: string, level: number) => {
    const isUnlocked = isLevelUnlocked(gameId, level);
    if (isUnlocked) {
      navigate(`/game/${gameId}/${level}`);
    } else {
      if (level >= 3) {
        toast.error("A practitioner hasn't assigned you this level yet.");
      }
    }
  };

  const handleNotificationClick = (notif: ProgressorNotification) => {
    const wasRead = notif.read;
    if (!wasRead) {
      setNotificationState((prev) => {
        const updated = markNotificationRead(prev, notif);
        persistNotificationState(updated);
        return updated;
      });
    }

    if (notif.kind === 'badge') {
      if (wasRead) {
        setShowNotifications(false);
        setShowBadges(true);
      }
      return;
    }

    setShowNotifications(false);
    if (
      isValidGameId(notif.gameId) &&
      typeof notif.levelNum === 'number' &&
      Number.isInteger(notif.levelNum) &&
      notif.levelNum >= 1 &&
      notif.levelNum <= 20
    ) {
      navigate(`/game/${getCanonicalRouteGameId(notif.gameId)}/${notif.levelNum}`);
    }
  };

  if (isVerifying) {
    return (
      <div className="min-h-screen w-full bg-background flex flex-col items-center justify-center font-google-sans">
        <div className="w-12 h-12 border-4 border-primary border-t-transparent rounded-full animate-spin"></div>
        <p className="mt-4 text-muted-foreground text-sm font-medium">Verifying secure session...</p>
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-background text-foreground overflow-x-hidden">
      {/* Header */}
      <div className="bg-card border-b border-border px-4 md:px-8 py-4 md:py-6">
        <div className="max-w-7xl mx-auto flex flex-col sm:flex-row items-start sm:items-center justify-between gap-4">
          <div className="flex items-center gap-3 sm:gap-4">
            <button
              onClick={() => setIsProfileModalOpen(true)}
              className="w-10 h-10 sm:w-12 sm:h-12 rounded-full border border-border overflow-hidden focus:outline-none focus:ring-2 focus:ring-primary hover:scale-105 active:scale-95 transition-all flex-shrink-0 cursor-pointer"
              aria-label="Open profile modal"
            >
              {isSafeAvatarUrl(userData?.avatar_url) ? (
                <img
                  src={userData!.avatar_url!}
                  alt="Profile"
                  className="w-full h-full object-cover"
                />
              ) : (
                <div className="w-full h-full bg-[#FF6347]/10 flex items-center justify-center text-[#FF6347]">
                  <User className="w-5 h-5 sm:w-6 sm:h-6" />
                </div>
              )}
            </button>
            <div>
              <h1 className="mb-0.5 text-lg sm:text-xl font-bold text-foreground">Ready for your Voyage?</h1>
              <p className="text-xs sm:text-sm text-muted-foreground">Choose a game to start playing</p>
            </div>
          </div>

          <div className="flex items-center gap-2 sm:gap-4 w-full sm:w-auto justify-between sm:justify-end border-t sm:border-t-0 pt-3 sm:pt-0 border-border/50">
            <ThemeToggle />

            {/* Badges Popover */}
            <div className="relative" ref={badgePopoverRef}>
              <button
                onClick={() => {
                  const nextShow = !showBadges;
                  if (nextShow) {
                    markBadgesViewed();
                  }
                  setShowBadges(nextShow);
                  setShowNotifications(false);
                }}
                className="p-3 sm:p-4 rounded-[1.5rem] sm:rounded-[2rem] bg-card shadow-lg hover:shadow-xl hover:scale-105 active:scale-95 transition-all duration-300 border border-border relative flex items-center justify-center text-foreground cursor-pointer"
                aria-label="Badges"
                title="Your Badges"
              >
                <Award className="w-5 h-5 sm:w-6 sm:h-6 text-yellow-500" />
                {hasUnseenBadges && (
                  <span
                    data-testid="unseen-badges-dot"
                    className="absolute top-2 right-2 w-3 h-3 sm:w-3.5 sm:h-3.5 bg-yellow-400 rounded-full ring-2 ring-card"
                  />
                )}
              </button>

              {showBadges && (
                <>
                  <div
                    className="fixed inset-0 bg-black/40 backdrop-blur-[1px] z-40 md:hidden"
                    onClick={() => setShowBadges(false)}
                    aria-hidden="true"
                  />
                  <div
                    role="dialog"
                    aria-label="Master Badges"
                    className="fixed inset-x-3 bottom-3 max-h-[75dvh] flex flex-col overflow-hidden bg-card border border-border rounded-[1.5rem] shadow-2xl p-4 pb-[calc(1rem+env(safe-area-inset-bottom))] z-50 animate-in fade-in slide-in-from-bottom-4 duration-200 md:animate-in md:fade-in md:slide-in-from-top-2 md:absolute md:inset-auto md:right-0 md:bottom-auto md:mt-3 md:w-80 md:max-h-none md:rounded-[2rem] md:p-6 md:block"
                  >
                    <div className="flex items-center justify-between mb-3 md:mb-4 border-b border-border pb-2 flex-shrink-0">
                      <h3 className="text-foreground font-bold text-sm md:text-base">Master Badges</h3>
                      <button
                        type="button"
                        onClick={() => setShowBadges(false)}
                        className="p-1.5 rounded-full hover:bg-secondary text-muted-foreground hover:text-foreground transition-colors md:hidden cursor-pointer"
                        aria-label="Close Master Badges"
                      >
                        <X className="w-4 h-4" />
                      </button>
                    </div>
                    <div className="overflow-y-auto overflow-x-hidden flex-1 min-h-0 pr-1 md:max-h-60">
                      {!earnedBadges || earnedBadges.length === 0 ? (
                        <div className="text-center py-6 text-xs sm:text-sm text-muted-foreground break-words">
                          Complete all the levels of a game to earn its Mastery Badge!
                        </div>
                      ) : (
                        <div className="grid grid-cols-1 min-[360px]:grid-cols-2 gap-2.5 md:block md:space-y-3">
                          {Array.from(new Set(safeEarnedBadges.map(getCanonicalBadgeKey))).map((canonicalBadgeId) => {
                            const gameId = canonicalBadgeId.replace('-master', '');
                            const gameName = getGameDisplayName(gameId);
                            return (
                              <div
                                key={canonicalBadgeId}
                                className="w-full flex items-center gap-2.5 md:gap-3 p-3 rounded-[1.25rem] text-xs sm:text-sm transition-all border bg-yellow-500/10 border-yellow-500/20 text-foreground font-medium"
                              >
                                <Award className="w-5 h-5 text-yellow-500 flex-shrink-0" />
                                <span className="break-words min-w-0 leading-snug">{gameName} Master</span>
                              </div>
                            );
                          })}
                        </div>
                      )}
                    </div>
                  </div>
                </>
              )}
            </div>

            {/* Notifications Popover */}
            <div className="relative" ref={popoverRef}>
              <button
                onClick={() => {
                  const nextShow = !showNotifications;
                  setShowNotifications(nextShow);
                  setShowBadges(false);
                }}
                className="p-3 sm:p-4 rounded-[1.5rem] sm:rounded-[2rem] bg-card shadow-lg hover:shadow-xl hover:scale-105 active:scale-95 transition-all duration-300 border border-border relative flex items-center justify-center text-foreground cursor-pointer"
                aria-label={hasUnread ? `Notifications (${unreadCount} unread)` : 'Notifications'}
              >
                <Bell className="w-5 h-5 sm:w-6 sm:h-6" />
                {hasUnread && (
                  <span
                    data-testid="unread-notifications-dot"
                    className="absolute -top-1 -right-1 min-w-[1.25rem] h-5 px-1 bg-[#FF6347] text-white text-[10px] font-bold rounded-full ring-2 ring-card flex items-center justify-center"
                  >
                    {unreadCount}
                  </span>
                )}
              </button>

              {showNotifications && (
                <>
                  <div
                    className="fixed inset-0 bg-black/40 backdrop-blur-[1px] z-40 md:hidden"
                    onClick={() => setShowNotifications(false)}
                    aria-hidden="true"
                  />
                  <div
                    role="dialog"
                    aria-label="Notifications"
                    className="fixed inset-x-3 bottom-3 max-h-[75dvh] flex flex-col overflow-hidden bg-card border border-border rounded-[1.5rem] shadow-2xl p-4 pb-[calc(1rem+env(safe-area-inset-bottom))] z-50 animate-in fade-in slide-in-from-bottom-4 duration-200 md:animate-in md:fade-in md:slide-in-from-top-2 md:absolute md:inset-auto md:right-0 md:bottom-auto md:mt-3 md:w-80 md:max-h-none md:rounded-[2rem] md:p-6 md:block"
                  >
                    <div className="flex items-center justify-between gap-2 mb-3 md:mb-4 border-b border-border pb-2 flex-shrink-0">
                      <h3 className="text-foreground font-bold text-sm md:text-base">
                        Notifications{hasUnread ? ` (${unreadCount})` : ''}
                      </h3>
                      <div className="flex items-center gap-2">
                        {hasUnread && (
                          <button
                            type="button"
                            onClick={markAllRead}
                            className="text-xs font-semibold text-primary hover:underline cursor-pointer"
                          >
                            Mark all read
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={() => setShowNotifications(false)}
                          className="p-1.5 rounded-full hover:bg-secondary text-muted-foreground hover:text-foreground transition-colors md:hidden cursor-pointer"
                          aria-label="Close Notifications"
                        >
                          <X className="w-4 h-4" />
                        </button>
                      </div>
                    </div>
                    <div className="space-y-3 overflow-y-auto overflow-x-hidden flex-1 min-h-0 pr-1 md:max-h-60">
                      {notifications.length === 0 ? (
                        <div className="text-center py-6 text-xs sm:text-sm text-muted-foreground">
                          No new notifications
                        </div>
                      ) : (
                        [...notifications].reverse().map((notif) => (
                          <button
                            key={notif.key}
                            onClick={() => handleNotificationClick(notif)}
                            className={`w-full text-left p-3 rounded-[1.25rem] text-xs sm:text-sm transition-all border flex items-start gap-2.5 break-words whitespace-normal hover:scale-[1.02] active:scale-95 cursor-pointer ${
                              notif.read
                                ? 'bg-secondary/40 border-transparent text-muted-foreground hover:bg-secondary/60'
                                : notif.kind === 'badge'
                                  ? 'bg-yellow-500/10 border-yellow-500/30 text-foreground font-medium hover:bg-yellow-500/15'
                                  : 'bg-primary/10 border-primary/20 text-foreground font-medium hover:bg-primary/15'
                            }`}
                          >
                            {!notif.read && (
                              <span
                                className={`mt-1.5 w-2.5 h-2.5 rounded-full flex-shrink-0 ${
                                  notif.kind === 'badge' ? 'bg-yellow-500' : 'bg-[#FF6347]'
                                }`}
                                aria-label="Unread"
                              />
                            )}
                            <span className="flex-1 min-w-0">
                              {notif.kind === 'badge' && (
                                <span className="inline-flex items-center gap-1 text-yellow-600 dark:text-yellow-400 font-semibold mr-1">
                                  <Award className="w-3.5 h-3.5 inline" />
                                </span>
                              )}
                              {notif.text}
                            </span>
                          </button>
                        ))
                      )}
                    </div>
                  </div>
                </>
              )}
            </div>

            <button
              onClick={() => setShowLogoutModal(true)}
              className="flex items-center gap-2 px-4 sm:px-6 py-2.5 sm:py-3 rounded-[1.25rem] sm:rounded-[1.5rem] bg-secondary hover:bg-muted hover:scale-105 active:scale-95 transition-all border border-border text-foreground font-bold text-xs sm:text-sm cursor-pointer"
            >
              <LogOut className="w-4 h-4 sm:w-5 sm:h-5" />
              <span>Logout</span>
            </button>
          </div>
        </div>
      </div>

      {/* Main Content */}
      <div className="max-w-7xl mx-auto px-4 md:px-8 py-6 md:py-12">
        {!selectedGame ? (
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4 md:gap-8">
            {GAMES.map((game, index) => {
              const Icon = game.icon;
              return (
                <button
                  key={game.id}
                  onClick={() => navigate(`/${game.id}/levels`)}
                  className="group bg-card rounded-[1.5rem] sm:rounded-[2rem] border border-border p-6 md:p-8 hover:shadow-2xl hover:scale-105 active:scale-95 transition-all duration-300 text-left overflow-hidden relative animate-in fade-in slide-in-from-bottom-4"
                  style={{ animationDelay: `${index * 100}ms` }}
                >
                  <div className={`absolute inset-0 bg-gradient-to-br ${game.color} opacity-0 group-hover:opacity-10 transition-opacity duration-300`} />
                  <div className="relative z-10">
                    <div className="w-12 h-12 md:w-16 md:h-16 rounded-2xl bg-primary/10 flex items-center justify-center mb-4 group-hover:scale-110 transition-transform duration-300">
                      <Icon className="w-8 h-8 md:w-10 md:h-10 text-primary" />
                    </div>
                    <h2 className="mb-2 text-lg md:text-xl text-foreground font-bold">{game.name}</h2>
                    <p className="text-xs md:text-sm text-muted-foreground">{game.description}</p>
                  </div>
                </button>
              );
            })}
          </div>
        ) : (
          <div>
            <button
              onClick={() => {
                setSelectedGame(null);
                if (progressorId) {
                  navigate(`/progressor/${progressorId}`);
                }
              }}
              className="mb-6 md:mb-8 px-5 md:px-6 py-2.5 md:py-3 rounded-[1.25rem] md:rounded-[1.5rem] bg-secondary hover:bg-muted hover:scale-105 active:scale-95 transition-all duration-300 border border-border text-foreground text-sm font-bold"
            >
              ← Back to Games
            </button>

            <div className="bg-card rounded-[1.5rem] sm:rounded-[2rem] border border-border p-4 sm:p-6 md:p-8">
              <div className="flex flex-col sm:flex-row items-start sm:items-center gap-4 sm:gap-6 mb-6 md:mb-8">
                {(() => {
                  const game = GAMES.find((g) => g.id === selectedGame);
                  const Icon = game?.icon;
                  return (
                    <>
                      <div className="w-16 h-16 sm:w-20 sm:h-20 md:w-24 md:h-24 rounded-2xl sm:rounded-3xl bg-primary/10 flex items-center justify-center flex-shrink-0">
                        {Icon && <Icon className="w-10 h-10 sm:w-12 sm:h-12 md:w-16 md:h-16 text-primary" />}
                      </div>
                      <div>
                        <h1 className="mb-1 text-xl sm:text-2xl md:text-3xl font-extrabold text-foreground">{game?.name}</h1>
                        <p className="text-xs sm:text-sm text-muted-foreground">{game?.description}</p>
                      </div>
                    </>
                  );
                })()}
              </div>

              <h3 className="mb-4 sm:mb-6 text-base sm:text-lg font-bold text-foreground">Select a Level</h3>
              <div className="grid grid-cols-5 md:grid-cols-10 gap-2 sm:gap-4">
                {Array.from({ length: 10 }, (_, i) => i + 1).map((level) => {
                  const isAssigned = hasLevelKey(safeAssignedLevels, selectedGame, level);
                  const isUnlocked = isLevelUnlocked(selectedGame, level);
                  const isCompleted = hasLevelKey(safeCompletedLevels, selectedGame, level);

                  const levelButton = (
                    <button
                      key={level}
                      onClick={() => handleLevelClick(selectedGame, level)}
                      className={`aspect-square rounded-[1rem] sm:rounded-[1.5rem] transition-all duration-300 shadow-md sm:shadow-lg relative flex flex-col items-center justify-center p-1 sm:p-2 border ${
                        isUnlocked
                          ? isCompleted
                            ? 'bg-primary/20 border-primary text-primary hover:scale-110'
                            : 'bg-primary text-primary-foreground hover:scale-110 hover:shadow-2xl active:scale-95 border-primary'
                          : 'bg-secondary border-border text-muted-foreground opacity-50 cursor-pointer'
                      } ${isAssigned && isUnlocked ? 'ring-2 sm:ring-4 ring-primary/50' : ''}`}
                    >
                      <div className="flex items-center justify-center gap-1">
                        <span className="text-base sm:text-2xl font-bold">{level}</span>
                        {!isUnlocked && <Lock className="w-3 h-3 sm:w-4 sm:h-4 text-muted-foreground" />}
                      </div>
                      {isCompleted && (
                        <span className="text-[8px] sm:text-[10px] text-primary font-semibold mt-0.5">Done</span>
                      )}
                      {level >= 3 && !isUnlocked && (
                        <span className="text-[7px] sm:text-[8px] text-muted-foreground font-medium mt-0.5 text-center leading-tight px-0.5 hidden sm:block">Req.</span>
                      )}
                    </button>
                  );

                  if (level >= 3 && !isUnlocked) {
                    return (
                      <Tooltip key={level}>
                        <TooltipTrigger asChild>
                          {levelButton}
                        </TooltipTrigger>
                        <TooltipContent>
                          Practitioner Assignment Required
                        </TooltipContent>
                      </Tooltip>
                    );
                  }

                  return levelButton;
                })}
              </div>

              <div className="mt-6 md:mt-8 p-4 sm:p-6 rounded-[1.25rem] sm:rounded-[1.5rem] bg-primary/10 border border-primary/20 flex items-center gap-2 sm:gap-3">
                <Target className="w-5 h-5 text-primary flex-shrink-0" />
                <p className="text-xs sm:text-sm text-primary font-medium">
                  Tip: Levels with a ring around them are assigned by your practitioner!
                </p>
              </div>
            </div>
          </div>
        )}
      </div>

      <LogoutConfirmModal 
        isOpen={showLogoutModal} 
        onClose={() => setShowLogoutModal(false)} 
        onConfirm={handleLogoutConfirm} 
      />

      <ProfileModal
        isOpen={isProfileModalOpen}
        onClose={() => setIsProfileModalOpen(false)}
        role="progressor"
        userId={progressorId || ''}
        userData={userData}
        onUpdate={(newAvatarUrl) => {
          setUserData(prev => prev ? { ...prev, avatar_url: newAvatarUrl } : null);
        }}
      />
    </div>
  );
}
