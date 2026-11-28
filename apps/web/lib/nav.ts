export interface NavItem { href: string; label: string; anyOf: string[] | null }

/** Modules shown in the shared navigation. `anyOf: null` = every signed-in user. Derived from server-provided permissions. */
export const NAV: NavItem[] = [
  { href: '/dashboard', label: 'Dashboard', anyOf: null },
  { href: '/procurement', label: 'Procurement', anyOf: ['procurement:read'] },
  { href: '/approvals', label: 'Approvals', anyOf: ['approvals:decide'] },
  { href: '/inventory', label: 'Inventory', anyOf: ['inventory:read'] },
  { href: '/sales', label: 'Sales', anyOf: ['sales:read'] },
  { href: '/finance', label: 'Finance', anyOf: ['finance:read'] },
  { href: '/reports', label: 'Reports', anyOf: ['reporting:read'] },
  { href: '/admin', label: 'Administration', anyOf: ['admin:manage'] },
];

export const visibleNav = (permissions: string[]) => NAV.filter((n) => n.anyOf === null || n.anyOf.some((p) => permissions.includes(p)));
export const canOpen = (href: string, permissions: string[]) => { const n = NAV.find((x) => href === x.href || href.startsWith(x.href + '/')); return !n || n.anyOf === null || n.anyOf.some((p) => permissions.includes(p)); };

export const ROLE_LABEL: Record<string, string> = {
  procurement_officer: 'Procurement Officer', warehouse_operator: 'Warehouse Operator', sales_user: 'Sales User',
  finance_officer: 'Finance Officer', department_manager: 'Department Manager', erp_admin: 'ERP Administrator',
};
