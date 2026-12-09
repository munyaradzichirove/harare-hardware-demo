/* =========================================================
   Roles and permissions: the ONE place that says who may do what.

   viewer       products.read
   editor       viewer + products.write, images.upload
   owner        editor + products.delete, users.manage
                (but never creates, edits or removes a super_admin)
   super_admin  everything, including features.manage

   Every admin route in src/index.js names the permission it needs.
   ========================================================= */

export const ROLES = ['viewer', 'editor', 'owner', 'super_admin'];

// Use as a route's permission when any active admin user may call it (e.g. /me)
export const ANY_ADMIN = 'any';

const VIEWER = ['products.read'];
const EDITOR = [...VIEWER, 'products.write', 'images.upload'];
const OWNER = [...EDITOR, 'products.delete', 'users.manage'];
const SUPER_ADMIN = [...OWNER, 'features.manage'];

const ROLE_PERMISSIONS = {
  viewer: VIEWER,
  editor: EDITOR,
  owner: OWNER,
  super_admin: SUPER_ADMIN,
};

// The list of permissions for a role (empty for an unknown role)
export function permissionsFor(role) {
  return Object.hasOwn(ROLE_PERMISSIONS, role) ? [...ROLE_PERMISSIONS[role]] : [];
}

// May this admin user do this? Unknown roles and unknown permissions are always "no".
export function can(user, permission) {
  if (!user || !user.role) return false;
  if (permission === ANY_ADMIN) return ROLES.includes(user.role);
  return permissionsFor(user.role).includes(permission);
}

// Only a super_admin may create, change or remove a super_admin.
// targetRoles: the user's current role and/or the role being given.
export function canManageRoles(actor, ...targetRoles) {
  if (!can(actor, 'users.manage')) return false;
  if (actor.role === 'super_admin') return true;
  return !targetRoles.includes('super_admin');
}
