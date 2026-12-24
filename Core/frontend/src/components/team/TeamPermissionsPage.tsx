import React, { useState } from 'react';
import { useApp } from '../../context/AppContext';
import { TeamMember, UserRole } from '../../types';
import { UserModal } from '../modals/UserModal';
import { ConfirmDialog } from '../modals/ConfirmDialog';
import { Plus, Shield, Trash2, Lock } from 'lucide-react';
import { PlatformIcon } from '../PlatformIcon';
import { ROLE_BADGE_LABELS, ROLE_LIST, canManageTeam, hasMinRole } from '../../lib/rbac';

export const TeamPermissionsPage: React.FC = () => {
  const { members, assets, accessibleAssets, currentUser, addMember, updateMember, deleteMember } = useApp();
  const isManagerOrAbove = canManageTeam(currentUser?.role);
  const isSuperAdmin = hasMinRole(currentUser?.role, 'Super Admin');
  const assignableRoles = isSuperAdmin ? ROLE_LIST : ROLE_LIST.filter(r => r !== 'Super Admin');

  const [selectedMember, setSelectedMember] = useState<TeamMember | null>(null);
  const [isModalOpen, setIsModalOpen] = useState<boolean>(false);
  const [memberToDelete, setMemberToDelete] = useState<TeamMember | null>(null);

  const handleOpenAdd = () => {
    setSelectedMember(null);
    setIsModalOpen(true);
  };

  const handleOpenEdit = (m: TeamMember) => {
    setSelectedMember(m);
    setIsModalOpen(true);
  };

  const handleRoleChange = (member: TeamMember, newRole: UserRole) => {
    updateMember({
      ...member,
      role: newRole
    });
  };

  return (
    <div className="space-y-6">
      
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 pb-2 border-b border-slate-200/80 dark:border-slate-800/80">
        <div>
          <h1 className="text-2xl font-bold font-display text-slate-900 dark:text-white tracking-tight">
            Team & Asset Permissions
          </h1>
          <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
            Scope content publishing, scheduling, and analytics access per social asset.
          </p>
        </div>

        {isManagerOrAbove && (
          <button
            onClick={handleOpenAdd}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold rounded-lg bg-indigo-600 hover:bg-indigo-700 text-white shadow-xs transition-colors self-start sm:self-auto"
          >
            <Plus className="w-3.5 h-3.5" />
            <span>Add User</span>
          </button>
        )}
      </div>

      
      <div className="rounded-xl border border-slate-200/80 dark:border-slate-800 bg-white dark:bg-slate-900 shadow-2xs overflow-hidden">
        <div className="p-4 border-b border-slate-100 dark:border-slate-800 flex items-center justify-between">
          <h2 className="text-sm font-semibold text-slate-900 dark:text-white">
            Workspace Members ({members.length})
          </h2>
          <span className="text-xs text-slate-500 dark:text-slate-400">
            {isManagerOrAbove
              ? 'Managers govern L1–L4 accounts and asset scope; Super Admins govern all tiers.'
              : 'View team & senior status; sub-allocate your own channels and reset passwords for Uploader & Analyst roles.'}
          </span>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse text-xs">
            <thead>
              <tr className="border-b border-slate-200 dark:border-slate-800 bg-slate-50/50 dark:bg-slate-800/30 text-slate-500 dark:text-slate-400 font-semibold">
                <th className="py-3 px-4">Member Info</th>
                <th className="py-3 px-4">Role</th>
                <th className="py-3 px-4">Assigned Social Assets</th>
                <th className="py-3 px-4">Status</th>
                <th className="py-3 px-4 text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 dark:divide-slate-800/60 text-slate-700 dark:text-slate-300">
              {members.length === 0 ? (
                <tr>
                  <td colSpan={5} className="py-12 text-center text-slate-400">
                    No team members found in this workspace.
                  </td>
                </tr>
              ) : members.map(member => {
                const assignedAssets = assets.filter(a =>
                  hasMinRole(member.role, 'Manager')
                    ? true
                    : member.assignedAssetIds.includes('all') || member.assignedAssetIds.includes(a.id)
                );
                const canSubAllocateTarget =
                  !isManagerOrAbove && (member.role === 'Uploader' || member.role === 'Analyst');
                const canEditTarget =
                  isManagerOrAbove && (isSuperAdmin || member.role !== 'Super Admin');
                const isSeniorRow =
                  (!isManagerOrAbove && hasMinRole(member.role, 'Manager')) ||
                  (isManagerOrAbove && !isSuperAdmin && member.role === 'Super Admin');

                return (
                  <tr key={member.id} className="hover:bg-slate-50/80 dark:hover:bg-slate-800/40 transition-colors">
                    
                    <td className="py-3.5 px-4 font-medium text-slate-900 dark:text-slate-100">
                      <div className="flex items-center gap-3">
                        <div className="w-8 h-8 rounded-full bg-indigo-100 dark:bg-indigo-950/70 text-indigo-700 dark:text-indigo-300 font-bold text-xs flex items-center justify-center shrink-0">
                          {member.avatar}
                        </div>
                        <div>
                          <div className="font-semibold text-xs">{member.name}</div>
                          <div className="text-[11px] text-slate-400">
                            @{member.username} · {member.phone} {member.email && `· ${member.email}`} {member.empId && `· ${member.empId}`}
                          </div>
                        </div>
                      </div>
                    </td>

                    
                    <td className="py-3.5 px-4 whitespace-nowrap">
                      {canEditTarget ? (
                        <select
                          value={member.role}
                          onChange={e => handleRoleChange(member, e.target.value as UserRole)}
                          className="text-xs px-2.5 py-1 rounded-md border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-800 dark:text-slate-200 font-medium focus:outline-none"
                        >
                          {assignableRoles.map(r => (
                            <option key={r} value={r}>{ROLE_BADGE_LABELS[r]}</option>
                          ))}
                        </select>
                      ) : (
                        <span className="inline-flex items-center px-2.5 py-1 rounded-md text-xs font-medium bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-200">
                          {ROLE_BADGE_LABELS[member.role] || member.role}
                        </span>
                      )}
                    </td>

                    
                    <td className="py-3.5 px-4">
                      <div className="flex flex-wrap gap-1.5 max-w-sm">
                        {hasMinRole(member.role, 'Manager') ? (
                          !isSeniorRow ? (
                            <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded text-[10px] font-semibold bg-indigo-50 dark:bg-indigo-950/50 text-indigo-700 dark:text-indigo-300 border border-indigo-200 dark:border-indigo-900">
                              👑 All Channels ({assets.length})
                            </span>
                          ) : (
                            <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded text-[10px] font-medium bg-slate-100 dark:bg-slate-800 text-slate-500 dark:text-slate-400 border border-slate-200/80 dark:border-slate-700">
                              Senior Tier
                            </span>
                          )
                        ) : assignedAssets.length > 0 ? (
                          assignedAssets.map(a => (
                            <span
                              key={a.id}
                              className="inline-flex items-center gap-1 px-2 py-0.5 rounded text-[10px] font-semibold bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-300 border border-slate-200/80 dark:border-slate-700"
                            >
                              <span className="text-indigo-600"><PlatformIcon platform={a.platform} className="w-3.5 h-3.5" /></span>
                              <span>{a.name}</span>
                            </span>
                          ))
                        ) : (
                          <span className="text-rose-500 font-medium text-[11px]">
                            No assets assigned
                          </span>
                        )}
                      </div>
                    </td>

                    
                    <td className="py-3.5 px-4 whitespace-nowrap">
                      <span className={`text-[11px] font-medium flex items-center gap-1 ${member.status === 'Active' ? 'text-emerald-600 dark:text-emerald-400' : 'text-slate-400'}`}>
                        <span className={`w-1.5 h-1.5 rounded-full ${member.status === 'Active' ? 'bg-emerald-500' : 'bg-slate-400'}`} />
                        <span>{member.status}</span>
                      </span>
                    </td>

                    
                    <td className="py-3.5 px-4 text-right whitespace-nowrap space-x-2">
                      {(canEditTarget || canSubAllocateTarget) && (
                        <button
                          onClick={() => handleOpenEdit(member)}
                          className="px-2.5 py-1 text-[11px] font-semibold rounded border border-slate-200 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800 text-slate-700 dark:text-slate-300 transition-colors"
                        >
                          {canEditTarget ? '⚙️ Edit / Assign' : '🔗 Sub-allocate / Password'}
                        </button>
                      )}

                      {canEditTarget && member.id !== currentUser?.id && (
                        <button
                          type="button"
                          onClick={() => setMemberToDelete(member)}
                          className="p-1 text-slate-400 hover:text-rose-600 transition-colors"
                          title="Delete member"
                          aria-label={`Remove ${member.name}`}
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </div>

      
      <div className="grid grid-cols-1 md:grid-cols-2 gap-5">
        <div className="p-5 rounded-xl border border-slate-200/80 dark:border-slate-800 bg-white dark:bg-slate-900 shadow-2xs space-y-2">
          <h3 className="text-sm font-semibold text-slate-900 dark:text-white flex items-center gap-2">
            <Shield className="w-4 h-4 text-indigo-600" />
            <span>Scoped Asset Security Model</span>
          </h3>
          <p className="text-xs text-slate-500 dark:text-slate-400 leading-relaxed">
            L1–L3 users only access their assigned social channels. L3 Executives can sub-allocate their own channels downstream to L1/L2 members.
          </p>
        </div>

        <div className="p-5 rounded-xl border border-slate-200/80 dark:border-slate-800 bg-white dark:bg-slate-900 shadow-2xs space-y-2">
          <h3 className="text-sm font-semibold text-slate-900 dark:text-white flex items-center gap-2">
            <Lock className="w-4 h-4 text-indigo-600" />
            <span>5-Tier Role Hierarchy</span>
          </h3>
          <div className="text-xs text-slate-500 dark:text-slate-400 space-y-1">
            <p>L1 Uploader → L2 Analyst → L3 Executive → L4 Manager → L5 Super Admin. Each tier inherits all capabilities below it.</p>
          </div>
        </div>
      </div>

      
      {isModalOpen && (
        <UserModal
          member={selectedMember}
          assets={isManagerOrAbove ? assets : accessibleAssets}
          currentUserRole={currentUser?.role}
          onClose={() => setIsModalOpen(false)}
          onSave={data => 'id' in data ? updateMember(data as TeamMember) : addMember(data)}
          onDelete={isManagerOrAbove ? deleteMember : undefined}
        />
      )}

      {memberToDelete && (
        <ConfirmDialog
          title="Remove Team Member"
          description={`Remove ${memberToDelete.name} from this workspace? They will immediately lose access to all assigned social assets.`}
          confirmLabel="Remove Member"
          variant="danger"
          onCancel={() => setMemberToDelete(null)}
          onConfirm={() => {
            deleteMember(memberToDelete.id);
            setMemberToDelete(null);
          }}
        />
      )}
    </div>
  );
};
