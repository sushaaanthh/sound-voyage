import React, { useState, useRef, useEffect } from 'react';
import { X, User, Upload, Trash2, Loader2, Bell, BellOff } from 'lucide-react';
import { supabase } from '@/lib/supabase';
import { isSafeAvatarUrl } from '@/lib/security';
import {
  getPushStatus,
  enablePushNotifications,
  disablePushNotifications,
} from '@/lib/pushNotifications';
import { toast } from 'sonner';

interface ProfileModalProps {
  isOpen: boolean;
  onClose: () => void;
  role: 'progressor' | 'practitioner';
  userId: string;
  userData: {
    id: string;
    name: string;
    age?: number;
    email?: string;
    avatar_url: string | null;
  } | null;
  onUpdate: (newAvatarUrl: string | null) => void;
}

const ALLOWED_AVATAR_TYPES: Record<string, string> = {
  'image/png': 'png',
  'image/jpeg': 'jpg',
  'image/webp': 'webp',
  'image/gif': 'gif',
};

export default function ProfileModal({
  isOpen,
  onClose,
  role,
  userId,
  userData,
  onUpdate,
}: ProfileModalProps) {
  const [isUploading, setIsUploading] = useState(false);
  const [isRemoving, setIsRemoving] = useState(false);
  const [pushState, setPushState] = useState<{
    supported: boolean;
    permission: NotificationPermission | 'unsupported';
    subscribed: boolean;
  }>({ supported: false, permission: 'unsupported', subscribed: false });
  const [isUpdatingPush, setIsUpdatingPush] = useState(false);
  const fileInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!isOpen) return;
    let active = true;
    getPushStatus().then((status) => {
      if (active) setPushState(status);
    });
    return () => {
      active = false;
    };
  }, [isOpen]);

  const handleTogglePush = async () => {
    if (isUpdatingPush) return;
    setIsUpdatingPush(true);
    try {
      if (pushState.subscribed) {
        await disablePushNotifications();
        toast.success('Device notifications disabled.');
      } else {
        const res = await enablePushNotifications();
        if (res.ok) {
          toast.success('Device notifications enabled.');
        } else if (res.status === 'denied') {
          toast.error('Notification permission was denied in your browser settings.');
        } else if (res.status === 'unconfigured') {
          toast.error('Push notifications are not configured on the server yet.');
        } else {
          toast.error('Unable to enable device notifications.');
        }
      }
      const next = await getPushStatus();
      setPushState(next);
    } finally {
      setIsUpdatingPush(false);
    }
  };

  if (!isOpen) return null;

  // Helper to extract validated file path belonging to this user from public URL
  const getPathFromUrl = (url: string) => {
    const parts = url.split('/avatars/');
    if (parts.length > 1) {
      const decoded = decodeURIComponent(parts[1].split('?')[0]);
      if (
        decoded &&
        userId &&
        decoded.startsWith(`${userId}-`) &&
        !decoded.includes('/') &&
        !decoded.includes('..')
      ) {
        return decoded;
      }
    }
    return null;
  };

  const verifyAvatarOwner = async (): Promise<boolean> => {
    if (!userId) return false;
    const { data: { user }, error } = await supabase.auth.getUser();
    if (error || !user) return false;

    const tableName = role === 'progressor' ? 'progressors' : 'practitioners';
    const { data } = await supabase
      .from(tableName)
      .select('id, auth_user_id')
      .eq('id', userId)
      .maybeSingle();

    return Boolean(data && data.auth_user_id === user.id);
  };

  const handleUploadClick = () => {
    fileInputRef.current?.click();
  };

  const handleFileChange = async (event: React.ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    if (!file) return;

    // Strictly allow safe raster image MIME types (block SVG/script uploads)
    const safeExt = ALLOWED_AVATAR_TYPES[file.type];
    if (!safeExt) {
      toast.error('Please upload a PNG, JPG, WEBP, or GIF image.');
      return;
    }

    // Validate file size (max 5MB)
    const maxSize = 5 * 1024 * 1024;
    if (file.size > maxSize) {
      toast.error('Image size should be less than 5MB.');
      return;
    }

    setIsUploading(true);
    try {
      const owned = await verifyAvatarOwner();
      if (!owned) {
        throw new Error('Unauthorized profile update.');
      }

      const filePath = `${userId}-${Date.now()}.${safeExt}`;

      // 1. Upload to Supabase Storage
      const { error: uploadError } = await supabase.storage
        .from('avatars')
        .upload(filePath, file, {
          cacheControl: '3600',
          contentType: file.type,
          upsert: false,
        });

      if (uploadError) {
        throw new Error('Storage upload failed: ' + uploadError.message);
      }

      // 2. Retrieve and validate public URL
      const { data: { publicUrl } } = supabase.storage
        .from('avatars')
        .getPublicUrl(filePath);

      if (!isSafeAvatarUrl(publicUrl)) {
        throw new Error('Invalid avatar URL returned by storage.');
      }

      // 3. Update the respective database table
      const tableName = role === 'progressor' ? 'progressors' : 'practitioners';
      const { error: dbError } = await supabase
        .from(tableName)
        .update({ avatar_url: publicUrl })
        .eq('id', userId);

      if (dbError) {
        throw new Error('Database update failed: ' + dbError.message);
      }

      // 4. Delete old owned avatar file from storage to save space
      if (userData?.avatar_url) {
        const oldPath = getPathFromUrl(userData.avatar_url);
        if (oldPath) {
          supabase.storage.from('avatars').remove([oldPath]).catch(err => {
            console.error('Failed to delete old avatar:', err);
          });
        }
      }

      // 5. Update local state in parent and notify success
      onUpdate(publicUrl);
      toast.success('Profile picture updated successfully!');
    } catch (err: any) {
      console.error('Upload avatar error:', err);
      toast.error(err.message || 'An error occurred during avatar upload.');
    } finally {
      setIsUploading(false);
      if (fileInputRef.current) {
        fileInputRef.current.value = '';
      }
    }
  };

  const handleRemoveAvatar = async () => {
    if (!userData?.avatar_url) return;

    setIsRemoving(true);
    try {
      const owned = await verifyAvatarOwner();
      if (!owned) {
        throw new Error('Unauthorized profile update.');
      }

      const tableName = role === 'progressor' ? 'progressors' : 'practitioners';

      // 1. Update database table
      const { error: dbError } = await supabase
        .from(tableName)
        .update({ avatar_url: null })
        .eq('id', userId);

      if (dbError) {
        throw new Error('Database update failed: ' + dbError.message);
      }

      // 2. Delete file from storage
      const oldPath = getPathFromUrl(userData.avatar_url);
      if (oldPath) {
        const { error: removeError } = await supabase.storage
          .from('avatars')
          .remove([oldPath]);

        if (removeError) {
          console.warn('Could not delete file from storage bucket:', removeError.message);
        }
      }

      // 3. Update parent state
      onUpdate(null);
      toast.success('Profile picture removed.');
    } catch (err: any) {
      console.error('Remove avatar error:', err);
      toast.error(err.message || 'An error occurred while removing the avatar.');
    } finally {
      setIsRemoving(false);
    }
  };

  return (
    <div className="fixed inset-0 bg-black/40 backdrop-blur-sm flex items-center justify-center z-50 p-6 animate-in fade-in duration-200">
      {/* Modal Card */}
      <div
        className="bg-card/95 dark:bg-card/90 backdrop-blur-2xl border border-border/40 rounded-[2rem] p-8 max-w-md w-full shadow-2xl animate-in zoom-in-95 duration-200 relative text-foreground"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Close Button */}
        <button
          onClick={onClose}
          type="button"
          className="absolute top-6 right-6 p-2 hover:bg-secondary/50 rounded-[1rem] hover:scale-110 active:scale-95 transition-all duration-300 text-muted-foreground hover:text-foreground cursor-pointer"
          aria-label="Close modal"
        >
          <X className="w-5 h-5" />
        </button>

        {/* Modal Content */}
        <div className="flex flex-col items-center mt-4">
          <h2 className="text-2xl font-extrabold tracking-tight mb-6">User Profile</h2>

          {/* Large Avatar Preview */}
          <div className="relative group w-28 h-28 mb-6 rounded-full border-4 border-primary/20 overflow-hidden flex items-center justify-center bg-[#FF6347]/10">
            {isUploading ? (
              <div className="absolute inset-0 bg-black/25 flex items-center justify-center z-10">
                <Loader2 className="w-8 h-8 animate-spin text-white" />
              </div>
            ) : isRemoving ? (
              <div className="absolute inset-0 bg-black/25 flex items-center justify-center z-10">
                <Loader2 className="w-8 h-8 animate-spin text-white" />
              </div>
            ) : null}

            {isSafeAvatarUrl(userData?.avatar_url) ? (
              <img
                src={userData!.avatar_url!}
                alt={userData!.name}
                className="w-full h-full object-cover transition-transform duration-500 group-hover:scale-105"
              />
            ) : (
              <User className="w-12 h-12 text-[#FF6347]" />
            )}
          </div>

          {/* Avatar Management Buttons */}
          <div className="flex flex-col items-center gap-3 w-full mb-8">
            <button
              onClick={handleUploadClick}
              disabled={isUploading || isRemoving}
              className="flex items-center justify-center gap-2 px-6 py-2.5 rounded-[1.25rem] bg-primary hover:bg-primary/95 text-primary-foreground font-bold hover:scale-105 active:scale-95 transition-all duration-300 cursor-pointer disabled:opacity-50 disabled:scale-100 disabled:pointer-events-none w-full max-w-[200px]"
            >
              <Upload className="w-4 h-4" />
              Upload Photo
            </button>

            {userData?.avatar_url && (
              <button
                onClick={handleRemoveAvatar}
                disabled={isUploading || isRemoving}
                className="flex items-center justify-center gap-2 px-6 py-2 text-sm font-semibold text-destructive hover:text-destructive/80 transition-colors duration-300 disabled:opacity-50 disabled:pointer-events-none cursor-pointer"
              >
                <Trash2 className="w-4 h-4" />
                Remove Photo
              </button>
            )}

            {/* Hidden File Input */}
            <input
              type="file"
              ref={fileInputRef}
              onChange={handleFileChange}
              accept="image/png,image/jpeg,image/webp,image/gif"
              className="hidden"
            />
          </div>

          {/* Details Section */}
          <div className="w-full bg-secondary/40 border border-border/40 rounded-[1.5rem] p-6 space-y-4">
            <div>
              <span className="text-xs uppercase font-extrabold tracking-wider text-muted-foreground block mb-1">
                Name
              </span>
              <p className="text-base font-bold text-foreground">
                {userData?.name || 'Loading...'}
              </p>
            </div>

            {role === 'progressor' ? (
              <>
                <div>
                  <span className="text-xs uppercase font-extrabold tracking-wider text-muted-foreground block mb-1">
                    Progressor ID
                  </span>
                  <p className="text-base font-mono font-bold text-foreground">
                    {userId}
                  </p>
                </div>
                <div>
                  <span className="text-xs uppercase font-extrabold tracking-wider text-muted-foreground block mb-1">
                    Age
                  </span>
                  <p className="text-base font-bold text-foreground">
                    {userData?.age ?? 'N/A'} years
                  </p>
                </div>
              </>
            ) : (
              <>
                <div>
                  <span className="text-xs uppercase font-extrabold tracking-wider text-muted-foreground block mb-1">
                    Practitioner ID
                  </span>
                  <p className="text-base font-mono font-bold text-foreground">
                    {userId}
                  </p>
                </div>
                <div>
                  <span className="text-xs uppercase font-extrabold tracking-wider text-muted-foreground block mb-1">
                    Email
                  </span>
                  <p className="text-base font-bold text-foreground break-all">
                    {userData?.email || 'N/A'}
                  </p>
                </div>
              </>
            )}

            {pushState.supported && (
              <div className="pt-3 border-t border-border/40 flex items-center justify-between gap-3">
                <div className="min-w-0">
                  <span className="text-xs uppercase font-extrabold tracking-wider text-muted-foreground block">
                    Notifications
                  </span>
                  <p className="text-xs text-muted-foreground">
                    {pushState.permission === 'denied'
                      ? 'Blocked in browser'
                      : pushState.subscribed
                        ? 'Enabled on this device'
                        : 'Receive updates when closed'}
                  </p>
                </div>
                <button
                  type="button"
                  onClick={handleTogglePush}
                  disabled={isUpdatingPush || pushState.permission === 'denied'}
                  className={`flex items-center gap-1.5 px-4 py-2 rounded-[1rem] text-xs font-bold transition-all cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed ${
                    pushState.subscribed
                      ? 'bg-secondary text-foreground border border-border hover:bg-muted'
                      : 'bg-primary text-primary-foreground hover:bg-primary/90'
                  }`}
                >
                  {pushState.subscribed ? (
                    <>
                      <BellOff className="w-3.5 h-3.5" />
                      Disable
                    </>
                  ) : (
                    <>
                      <Bell className="w-3.5 h-3.5" />
                      Enable
                    </>
                  )}
                </button>
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
