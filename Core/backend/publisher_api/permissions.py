from rest_framework.permissions import BasePermission

from .models import TeamMember

ROLE_LEVELS = {
    'Uploader': 1,
    'Analyst': 2,
    'Executive': 3,
    'Manager': 4,
    'Super Admin': 5,
}


def get_role_level(user_or_role):
    role = getattr(user_or_role, 'role', user_or_role)
    return ROLE_LEVELS.get(role, 0)


def has_min_role(user, min_role):
    return (
        isinstance(user, TeamMember)
        and user.is_active
        and get_role_level(user.role) >= ROLE_LEVELS[min_role]
    )


class IsSignedInMember(BasePermission):
    def has_permission(self, request, view):
        return isinstance(request.user, TeamMember) and request.user.is_active


class _MinRolePermission(BasePermission):
    min_role = 'Uploader'

    def has_permission(self, request, view):
        return has_min_role(request.user, self.min_role)


class IsAnalystOrAbove(_MinRolePermission):
    min_role = 'Analyst'


class IsExecutiveOrAbove(_MinRolePermission):
    min_role = 'Executive'


class IsManagerOrAbove(_MinRolePermission):
    min_role = 'Manager'


class IsSuperAdmin(_MinRolePermission):
    min_role = 'Super Admin'


IsAdminMember = IsManagerOrAbove
