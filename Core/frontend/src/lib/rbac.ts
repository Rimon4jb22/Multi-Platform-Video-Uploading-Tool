import { UserRole } from '../types';

const ROLE_LEVEL: Record<UserRole, number> = {
  Uploader: 1,
  Analyst: 2,
  Executive: 3,
  Manager: 4,
  'Super Admin': 5,
};

export const ROLE_LIST: UserRole[] = [
  'Uploader',
  'Analyst',
  'Executive',
  'Manager',
  'Super Admin',
];

export const ROLE_BADGE_LABELS: Record<UserRole, string> = {
  Uploader: 'L1 · Uploader',
  Analyst: 'L2 · Analyst',
  Executive: 'L3 · Executive',
  Manager: 'L4 · Manager',
  'Super Admin': 'L5 · Super Admin',
};

export function getRoleLevel(role?: UserRole | string | null): number {
  if (!role) return 0;
  return ROLE_LEVEL[role as UserRole] ?? 0;
}

export function hasMinRole(
  role: UserRole | string | null | undefined,
  minRole: UserRole
): boolean {
  return getRoleLevel(role) >= ROLE_LEVEL[minRole];
}

export function canAccessPage(
  role: UserRole | string | null | undefined,
  page: string
): boolean {
  switch (page) {
    case 'overview':
    case 'library':
    case 'create':
      return hasMinRole(role, 'Uploader');
    case 'calendar':
    case 'analytics':
      return hasMinRole(role, 'Analyst');
    case 'bulk-upload':
    case 'assets':
    case 'team':
      return hasMinRole(role, 'Executive');
    case 'settings':
      return hasMinRole(role, 'Manager');
    default:
      return hasMinRole(role, 'Uploader');
  }
}

export const canSaveDraft = (role?: UserRole | string | null) => hasMinRole(role, 'Analyst');
export const canEditQueueItem = (role?: UserRole | string | null) => hasMinRole(role, 'Analyst');
export const canRetryOrReschedule = (role?: UserRole | string | null) => hasMinRole(role, 'Analyst');
export const canDeleteQueueItem = (role?: UserRole | string | null) => hasMinRole(role, 'Analyst');
export const canManageAssets = (role?: UserRole | string | null) => hasMinRole(role, 'Manager');
export const canManageTeam = (role?: UserRole | string | null) => hasMinRole(role, 'Manager');
export const canEditOAuthGateway = (role?: UserRole | string | null) => hasMinRole(role, 'Super Admin');
export const canEditOAuthCallbackBase = (role?: UserRole | string | null) => hasMinRole(role, 'Manager');
export const canExportOAuthJson = (role?: UserRole | string | null) => hasMinRole(role, 'Super Admin');
export const canEditBrandName = (role?: UserRole | string | null) => hasMinRole(role, 'Super Admin');
