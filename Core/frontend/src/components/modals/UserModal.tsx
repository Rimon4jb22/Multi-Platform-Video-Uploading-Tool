import React, { useState, useEffect, useMemo } from 'react';
import { TeamMember, UserRole, SocialAsset } from '../../types';
import { X, Trash2, Check, Eye, EyeOff } from 'lucide-react';
import { PlatformIcon } from '../PlatformIcon';
import { useAccessibleDialog } from '../../hooks/useAccessibleDialog';
import { ROLE_BADGE_LABELS, ROLE_LIST, canManageTeam, hasMinRole } from '../../lib/rbac';

interface UserModalProps {
  member: TeamMember | null;
  assets: SocialAsset[];
  currentUserRole?: UserRole;
  onClose: () => void;
  onSave: (memberData: Omit<TeamMember, 'id'> | TeamMember) => Promise<boolean>;
  onDelete?: (id: string) => Promise<boolean>;
}

export const UserModal: React.FC<UserModalProps> = ({
  member,
  assets,
  currentUserRole = 'Manager',
  onClose,
  onSave,
  onDelete
}) => {
  const isManagerOrAbove = canManageTeam(currentUserRole);
  const isSuperAdmin = hasMinRole(currentUserRole, 'Super Admin');
  const isSubAllocateOnly = !isManagerOrAbove;
  const assignableRoles = isSuperAdmin ? ROLE_LIST : ROLE_LIST.filter(r => r !== 'Super Admin');
  const visibleAssetIds = useMemo(() => new Set(assets.map(a => a.id)), [assets]);
  const [name, setName] = useState<string>(member?.name || '');
  const [username, setUsername] = useState<string>(member?.username || '');
  const [email, setEmail] = useState<string>(member?.email || '');
  const [phone, setPhone] = useState<string>(member?.phone || '');
  const [empId, setEmpId] = useState<string>(member?.empId || '');
  const [password, setPassword] = useState<string>(member?.password || '');
  const [showPassword, setShowPassword] = useState<boolean>(false);
  const [enableSecondPassword, setEnableSecondPassword] = useState<boolean>(Boolean(member?.hasSecondPassword));
  const [secondPassword, setSecondPassword] = useState<string>('');
  const [showSecondPassword, setShowSecondPassword] = useState<boolean>(false);
  const [role, setRole] = useState<UserRole>(member?.role || 'Uploader');
  const [isConfirmingDelete, setIsConfirmingDelete] = useState<boolean>(false);
  const [assignedAssetIds, setAssignedAssetIds] = useState<string[]>(
    member
      ? (isSubAllocateOnly
          ? member.assignedAssetIds.filter(id => visibleAssetIds.has(id))
          : member.assignedAssetIds)
      : []
  );
  const [isSaving, setIsSaving] = useState(false);
  const [isDeleting, setIsDeleting] = useState(false);
  const dialogRef = useAccessibleDialog(onClose);

  useEffect(() => {
    if (member) {
      setName(member.name);
      setUsername(member.username);
      setEmail(member.email || '');
      setPhone(member.phone);
      setEmpId(member.empId);
      setPassword(member.password || '');
      setEnableSecondPassword(Boolean(member.hasSecondPassword));
      setSecondPassword('');
      setRole(member.role);
      setAssignedAssetIds(
        isSubAllocateOnly
          ? member.assignedAssetIds.filter(id => visibleAssetIds.has(id))
          : member.assignedAssetIds
      );
    }
  }, [member, isSubAllocateOnly, visibleAssetIds]);

  const handleToggleAsset = (assetId: string) => {
    setAssignedAssetIds(prev =>
      prev.includes(assetId) ? prev.filter(id => id !== assetId) : [...prev, assetId]
    );
  };

  const handleSelectAll = () => {
    setAssignedAssetIds(assets.map(a => a.id));
  };

  const handleClearAll = () => {
    setAssignedAssetIds([]);
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (isSaving || !username.trim() || (!isSubAllocateOnly && !phone.trim()) || (!member && password.length < 10)) return;
    if (isSuperAdmin && role === 'Super Admin' && enableSecondPassword && !member?.hasSecondPassword && secondPassword.length < 5) return;

    const mergedAssignedAssetIds = member && isSubAllocateOnly
      ? Array.from(new Set([...member.assignedAssetIds.filter(id => !visibleAssetIds.has(id)), ...assignedAssetIds]))
      : assignedAssetIds;

    const avatar =
      name
        .split(' ')
        .map(n => n[0])
        .join('')
        .slice(0, 2)
        .toUpperCase() || 'TM';

    const memberData: Omit<TeamMember, 'id'> | TeamMember = member ? {
        ...member,
        name: name.trim() || username.trim(),
        username: username.trim(),
        email: email.trim() || null,
        phone,
        empId,
        ...(password ? { password } : {}),
        ...(isSuperAdmin && role === 'Super Admin'
          ? (enableSecondPassword
              ? (secondPassword ? { secondPassword } : {})
              : (member.hasSecondPassword ? { clearSecondPassword: true } : {}))
          : {}),
        role,
        assignedAssetIds: mergedAssignedAssetIds,
        avatar
      } : {
        name: name.trim() || username.trim(),
        username: username.trim(),
        email: email.trim() || null,
        phone,
        empId,
        password,
        ...(isSuperAdmin && role === 'Super Admin' && enableSecondPassword && secondPassword ? { secondPassword } : {}),
        role,
        assignedAssetIds,
        status: 'Active',
        avatar,
        lastActive: 'Just joined'
      };
    setIsSaving(true);
    try {
      if (await onSave(memberData)) onClose();
    } finally {
      setIsSaving(false);
    }
  };

  const handleDelete = async () => {
    if (!member || !onDelete || isDeleting) return;
    if (!isConfirmingDelete) { setIsConfirmingDelete(true); return; }
    setIsDeleting(true);
    try { if (await onDelete(member.id)) onClose(); }
    finally { setIsDeleting(false); }
  };

  return (
    <div ref={dialogRef} role="dialog" aria-modal="true" aria-labelledby="member-dialog-title" tabIndex={-1} className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-900/60 backdrop-blur-xs">
      <div className="w-full max-w-lg rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 shadow-2xl overflow-hidden flex flex-col max-h-[90vh]">
        
        <div className="p-5 border-b border-slate-100 dark:border-slate-800 flex items-center justify-between">
          <h2 id="member-dialog-title" className="text-base font-bold text-slate-900 dark:text-white">
            {member ? `👥 Edit Member: ${member.name}` : '➕ Add Team Member & Scope Access'}
          </h2>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close team member dialog"
            className="p-1.5 rounded-lg text-slate-400 hover:text-slate-600 dark:hover:text-slate-200"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        
        <form onSubmit={handleSubmit} className="p-5 overflow-y-auto space-y-4 text-xs">
          
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label htmlFor="user-modal-username" className="text-xs font-semibold text-slate-700 dark:text-slate-300 block mb-1">Username <span className="text-rose-500">*</span></label>
              <input
                id="user-modal-username"
                data-modal-initial-focus
                type="text"
                required
                disabled={isSubAllocateOnly}
                autoComplete="username"
                placeholder="e.g. mahfuz.rahman"
                value={username}
                onChange={e => setUsername(e.target.value)}
                className="w-full text-xs px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50/70 dark:bg-slate-800/40 text-slate-900 dark:text-white focus:outline-none focus:border-indigo-600 disabled:opacity-60"
              />
            </div>
            <div>
              <label htmlFor="user-modal-name" className="text-xs font-semibold text-slate-700 dark:text-slate-300 block mb-1">Full Name <span className="text-slate-400 font-normal">(optional)</span></label>
              <input id="user-modal-name" type="text" disabled={isSubAllocateOnly} placeholder="Shown in the workspace" value={name} onChange={e => setName(e.target.value)}
                className="w-full text-xs px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50/70 dark:bg-slate-800/40 text-slate-900 dark:text-white focus:outline-none focus:border-indigo-600 disabled:opacity-60"
              />
            </div>
          </div>

          
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label htmlFor="user-modal-phone" className="text-xs font-semibold text-slate-700 dark:text-slate-300 block mb-1">
                Mobile Number <span className="text-rose-500">*</span>
              </label>
              <input
                id="user-modal-phone"
                type="tel"
                required={!isSubAllocateOnly}
                disabled={isSubAllocateOnly}
                placeholder="+880 1712-000000"
                value={phone}
                onChange={e => setPhone(e.target.value)}
                className="w-full text-xs px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50/70 dark:bg-slate-800/40 text-slate-900 dark:text-white focus:outline-none focus:border-indigo-600 disabled:opacity-60"
              />
            </div>
            <div>
              <label htmlFor="user-modal-email" className="text-xs font-semibold text-slate-700 dark:text-slate-300 block mb-1">Email Address <span className="text-slate-400 font-normal">(optional)</span></label>
              <input id="user-modal-email" type="email" disabled={isSubAllocateOnly} placeholder="name@example.com (optional)" value={email} onChange={e => setEmail(e.target.value)} className="w-full text-xs px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50/70 dark:bg-slate-800/40 text-slate-900 dark:text-white focus:outline-none focus:border-indigo-600 disabled:opacity-60" />
            </div>
          </div>
          <div>
            <label htmlFor="user-modal-empid" className="text-xs font-semibold text-slate-700 dark:text-slate-300 block mb-1">Employee ID <span className="text-slate-400 font-normal">(optional)</span></label>
              <input
                id="user-modal-empid"
                type="text"
                disabled={isSubAllocateOnly}
                placeholder="e.g. EMP-045"
                value={empId}
                onChange={e => setEmpId(e.target.value)}
                className="w-full text-xs px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50/70 dark:bg-slate-800/40 text-slate-900 dark:text-white focus:outline-none focus:border-indigo-600 disabled:opacity-60"
              />
          </div>

          
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label htmlFor="user-modal-password" className="text-xs font-semibold text-slate-700 dark:text-slate-300 block mb-1">
                Password
              </label>
              <div className="relative">
                <input
                  id="user-modal-password"
                  type={showPassword ? 'text' : 'password'}
                  required={!member}
                  minLength={member ? undefined : 10}
                  placeholder={member ? 'Leave blank to keep current password' : 'At least 10 characters'}
                  value={password}
                  onChange={e => setPassword(e.target.value)}
                  className="w-full text-xs pl-3 pr-9 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50/70 dark:bg-slate-800/40 text-slate-900 dark:text-white focus:outline-none focus:border-indigo-600"
                />
                <button
                  type="button"
                  onClick={() => setShowPassword(prev => !prev)}
                  aria-label={showPassword ? 'Hide password' : 'Show password'}
                  className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-600 dark:hover:text-slate-300 transition-colors cursor-pointer focus:outline-none"
                >
                  {showPassword ? <EyeOff className="w-3.5 h-3.5" /> : <Eye className="w-3.5 h-3.5" />}
                </button>
              </div>
            </div>
            <div>
              <label htmlFor="user-modal-role" className="text-xs font-semibold text-slate-700 dark:text-slate-300 block mb-1">
                Workspace Role
              </label>
              <select
                id="user-modal-role"
                value={role}
                onChange={e => setRole(e.target.value as UserRole)}
                disabled={isSubAllocateOnly || (!isSuperAdmin && member?.role === 'Super Admin')}
                className="w-full text-xs px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50/70 dark:bg-slate-800/40 text-slate-900 dark:text-white focus:outline-none focus:border-indigo-600 disabled:opacity-60"
              >
                {assignableRoles.map(r => (
                  <option key={r} value={r}>{ROLE_BADGE_LABELS[r]}</option>
                ))}
              </select>
            </div>
          </div>

          <p className="text-[11px] text-slate-500 dark:text-slate-400">
            {isSubAllocateOnly
              ? 'Executive mode: you can update password and toggle your own assigned social channels for Uploader & Analyst members.'
              : 'L1 Uploader → L2 Analyst → L3 Executive → L4 Manager → L5 Super Admin.'}
          </p>

          {isSuperAdmin && role === 'Super Admin' && (
            <div className="p-3.5 rounded-xl border border-indigo-200/80 dark:border-indigo-900/60 bg-indigo-50/40 dark:bg-indigo-950/20 space-y-2.5">
              <div className="flex items-center justify-between gap-3">
                <label htmlFor="user-modal-enable-second-password" className="flex items-center gap-2 text-xs font-semibold text-slate-800 dark:text-slate-200 cursor-pointer">
                  <input
                    id="user-modal-enable-second-password"
                    type="checkbox"
                    checked={enableSecondPassword}
                    onChange={e => {
                      setEnableSecondPassword(e.target.checked);
                      if (!e.target.checked) setSecondPassword('');
                    }}
                    className="rounded border-slate-300 text-indigo-600 focus:ring-indigo-500"
                  />
                  <span>Enable Super Admin Second Password (Optional)</span>
                </label>
                {member?.hasSecondPassword && (
                  <span className="px-2 py-0.5 rounded-full text-[10px] font-semibold bg-emerald-100 text-emerald-700 dark:bg-emerald-950/60 dark:text-emerald-300">
                    Active
                  </span>
                )}
              </div>
              {enableSecondPassword && (
                <div>
                  <label htmlFor="user-modal-second-password" className="text-xs font-semibold text-slate-700 dark:text-slate-300 block mb-1">
                    Second Password (Password 2)
                  </label>
                  <div className="relative">
                    <input
                      id="user-modal-second-password"
                      type={showSecondPassword ? 'text' : 'password'}
                      required={!member?.hasSecondPassword}
                      minLength={member?.hasSecondPassword && !secondPassword ? undefined : 5}
                      placeholder={member?.hasSecondPassword ? 'Leave blank to keep current second password' : 'At least 5 characters'}
                      value={secondPassword}
                      onChange={e => setSecondPassword(e.target.value)}
                      className="w-full text-xs pl-3 pr-9 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800/70 text-slate-900 dark:text-white focus:outline-none focus:border-indigo-600"
                    />
                    <button
                      type="button"
                      onClick={() => setShowSecondPassword(prev => !prev)}
                      aria-label={showSecondPassword ? 'Hide second password' : 'Show second password'}
                      className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-600 dark:hover:text-slate-300 transition-colors cursor-pointer focus:outline-none"
                    >
                      {showSecondPassword ? <EyeOff className="w-3.5 h-3.5" /> : <Eye className="w-3.5 h-3.5" />}
                    </button>
                  </div>
                  <p className="mt-1 text-[11px] text-slate-500 dark:text-slate-400">
                    When enabled, this Super Admin account must enter both Password 1 and Password 2 on every login.
                  </p>
                </div>
              )}
            </div>
          )}

          
          <div className="pt-2 border-t border-slate-100 dark:border-slate-800">
            <div className="flex items-center justify-between mb-1.5">
              <label className="text-xs font-bold uppercase tracking-wider text-slate-700 dark:text-slate-300">
                Assigned Social Assets ({assignedAssetIds.length} / {assets.length})
              </label>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={handleSelectAll}
                  className="text-[11px] font-semibold text-indigo-600 dark:text-indigo-400 hover:underline"
                >
                  Select All
                </button>
                <span className="text-slate-300 dark:text-slate-700">·</span>
                <button
                  type="button"
                  onClick={handleClearAll}
                  className="text-[11px] text-slate-500 hover:underline"
                >
                  Clear
                </button>
              </div>
            </div>

            <p className="text-[11px] text-slate-400 mb-2.5">
              Only checked assets will be accessible when this user logs in. Managers & Super Admins automatically manage all channels.
            </p>

            <div className="flex flex-wrap gap-2 max-h-36 overflow-y-auto p-1">
              {assets.map(asset => {
                const isAssigned = assignedAssetIds.includes(asset.id);
                return (
                  <button
                    key={asset.id}
                    type="button"
                    onClick={() => handleToggleAsset(asset.id)}
                    className={`inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-xs font-medium border transition-all ${
                      isAssigned
                        ? 'border-indigo-600 bg-indigo-50 dark:bg-indigo-950/40 text-indigo-700 dark:text-indigo-300 font-semibold'
                        : 'border-slate-200 dark:border-slate-800 text-slate-600 dark:text-slate-400 hover:bg-slate-50'
                    }`}
                  >
                    <span className="font-bold">
                      <PlatformIcon platform={asset.platform} className="w-4 h-4" />
                    </span>
                    <span>{asset.name}</span>
                    {isAssigned && <Check className="w-3 h-3 ml-0.5 text-indigo-600" />}
                  </button>
                );
              })}
            </div>
          </div>

          
          <div className="pt-4 border-t border-slate-100 dark:border-slate-800 flex items-center justify-between">
            {member && onDelete ? (
              <button
                type="button"
                onClick={handleDelete}
                disabled={isDeleting}
                className={`inline-flex items-center gap-1.5 px-3 py-2 text-xs font-semibold rounded-lg transition-colors ${
                  isConfirmingDelete
                    ? 'bg-rose-600 text-white hover:bg-rose-700 animate-pulse'
                    : 'text-rose-600 hover:text-rose-700 hover:bg-rose-50 dark:hover:bg-rose-950/40'
                }`}
              >
                <Trash2 className="w-3.5 h-3.5" />
                <span>{isDeleting ? 'Removing…' : isConfirmingDelete ? 'Click again to confirm' : 'Remove Member'}</span>
              </button>
            ) : (
              <div />
            )}

            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={onClose}
                className="px-4 py-2 text-xs font-semibold rounded-lg border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={isSaving}
                className="px-4 py-2 text-xs font-semibold rounded-lg bg-indigo-600 hover:bg-indigo-700 text-white shadow-xs"
              >
                {isSaving ? 'Saving…' : member ? 'Save Member' : 'Add User'}
              </button>
            </div>
          </div>
        </form>
      </div>
    </div>
  );
};
