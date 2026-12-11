export const ALL_ROLES = [
  'super_admin',
  'admin',
  'manager',
  'order_manager',
  'order_verification_staff',
  'customer_support_staff',
  'product_manager',
  'inventory_manager',
  'warehouse_staff',
  'courier_manager',
  'accountant',
  'marketing_manager',
  'content_manager',
  'vendor',
  'customer',
] as const;

export type UserRole = (typeof ALL_ROLES)[number];

export const STAFF_ROLES: readonly UserRole[] = [
  'super_admin',
  'admin',
  'manager',
  'order_manager',
  'order_verification_staff',
  'customer_support_staff',
  'product_manager',
  'inventory_manager',
  'warehouse_staff',
  'courier_manager',
  'accountant',
  'marketing_manager',
  'content_manager',
];

export const PERMISSIONS = {
  // Dashboard & Analytics
  DASHBOARD_VIEW: 'dashboard:view',
  REPORTS_VIEW: 'reports:view',
  REPORTS_FINANCIAL: 'reports:financial',

  // Staff, Roles & Super Admin
  STAFF_READ: 'staff:read',
  STAFF_MANAGE: 'staff:manage',
  ROLES_MANAGE: 'roles:manage',
  AUDIT_READ: 'audit:read',

  // Products, Categories, Brands
  CATALOG_READ: 'catalog:read',
  CATALOG_MANAGE: 'catalog:manage',
  REVIEWS_MODERATE: 'reviews:moderate',

  // Inventory & Warehouses & Suppliers
  INVENTORY_READ: 'inventory:read',
  INVENTORY_ADJUST: 'inventory:adjust',
  WAREHOUSE_MANAGE: 'warehouse:manage',
  SUPPLIER_MANAGE: 'supplier:manage',

  // Orders & Verification & Returns
  ORDERS_READ: 'orders:read',
  ORDERS_UPDATE: 'orders:update',
  ORDERS_VERIFY: 'orders:verify',
  RETURNS_MANAGE: 'returns:manage',
  INVOICES_MANAGE: 'invoices:manage',

  // Couriers & Delivery
  COURIER_CONFIG: 'courier:config',
  COURIER_DISPATCH: 'courier:dispatch',

  // Payments & COD
  PAYMENTS_READ: 'payments:read',
  PAYMENTS_MANAGE: 'payments:manage',

  // Marketing, Campaigns, Coupons, Flash Sales
  MARKETING_MANAGE: 'marketing:manage',

  // Support & Notifications
  SUPPORT_MANAGE: 'support:manage',
  NOTIFICATIONS_MANAGE: 'notifications:manage',

  // CMS, Branding, Homepage, SEO, Addresses
  CMS_MANAGE: 'cms:manage',
  SEO_MANAGE: 'seo:manage',
  ADDRESS_MANAGE: 'address:manage',

  // Customers
  CUSTOMERS_READ: 'customers:read',
  CUSTOMERS_MANAGE: 'customers:manage',

  // System, Security, Feature Flags, Webhooks, Backups & Operations
  SYSTEM_CONFIG: 'system:config',
  SECURITY_MANAGE: 'security:manage',
  FEATURE_FLAGS_MANAGE: 'feature_flags:manage',
  WEBHOOKS_MANAGE: 'webhooks:manage',
  BACKUP_MANAGE: 'backup:manage',
  APPROVALS_DECIDE: 'approvals:decide',
  BRANCHES_MANAGE: 'branches:manage',
  TASKS_MANAGE: 'tasks:manage',
  AI_READ: 'ai:read',
  AI_MANAGE: 'ai:manage',
} as const;

export type Permission = (typeof PERMISSIONS)[keyof typeof PERMISSIONS];

export const ROLE_DEFAULT_PERMISSIONS: Record<UserRole, string[]> = {
  super_admin: ['*'],
  admin: [
    PERMISSIONS.DASHBOARD_VIEW,
    PERMISSIONS.REPORTS_VIEW,
    PERMISSIONS.REPORTS_FINANCIAL,
    PERMISSIONS.STAFF_READ,
    PERMISSIONS.STAFF_MANAGE,
    PERMISSIONS.AUDIT_READ,
    PERMISSIONS.CATALOG_READ,
    PERMISSIONS.CATALOG_MANAGE,
    PERMISSIONS.REVIEWS_MODERATE,
    PERMISSIONS.INVENTORY_READ,
    PERMISSIONS.INVENTORY_ADJUST,
    PERMISSIONS.WAREHOUSE_MANAGE,
    PERMISSIONS.SUPPLIER_MANAGE,
    PERMISSIONS.ORDERS_READ,
    PERMISSIONS.ORDERS_UPDATE,
    PERMISSIONS.ORDERS_VERIFY,
    PERMISSIONS.RETURNS_MANAGE,
    PERMISSIONS.INVOICES_MANAGE,
    PERMISSIONS.COURIER_CONFIG,
    PERMISSIONS.COURIER_DISPATCH,
    PERMISSIONS.PAYMENTS_READ,
    PERMISSIONS.PAYMENTS_MANAGE,
    PERMISSIONS.MARKETING_MANAGE,
    PERMISSIONS.SUPPORT_MANAGE,
    PERMISSIONS.NOTIFICATIONS_MANAGE,
    PERMISSIONS.CMS_MANAGE,
    PERMISSIONS.SEO_MANAGE,
    PERMISSIONS.ADDRESS_MANAGE,
    PERMISSIONS.CUSTOMERS_READ,
    PERMISSIONS.CUSTOMERS_MANAGE,
    PERMISSIONS.FEATURE_FLAGS_MANAGE,
    PERMISSIONS.WEBHOOKS_MANAGE,
    PERMISSIONS.APPROVALS_DECIDE,
    PERMISSIONS.BRANCHES_MANAGE,
    PERMISSIONS.TASKS_MANAGE,
    PERMISSIONS.AI_READ,
    PERMISSIONS.AI_MANAGE,
  ],
  manager: [
    PERMISSIONS.DASHBOARD_VIEW,
    PERMISSIONS.REPORTS_VIEW,
    PERMISSIONS.STAFF_READ,
    PERMISSIONS.CATALOG_READ,
    PERMISSIONS.CATALOG_MANAGE,
    PERMISSIONS.REVIEWS_MODERATE,
    PERMISSIONS.INVENTORY_READ,
    PERMISSIONS.INVENTORY_ADJUST,
    PERMISSIONS.ORDERS_READ,
    PERMISSIONS.ORDERS_UPDATE,
    PERMISSIONS.ORDERS_VERIFY,
    PERMISSIONS.RETURNS_MANAGE,
    PERMISSIONS.INVOICES_MANAGE,
    PERMISSIONS.COURIER_DISPATCH,
    PERMISSIONS.MARKETING_MANAGE,
    PERMISSIONS.SUPPORT_MANAGE,
    PERMISSIONS.CMS_MANAGE,
    PERMISSIONS.CUSTOMERS_READ,
    PERMISSIONS.TASKS_MANAGE,
    PERMISSIONS.AI_READ,
  ],
  order_manager: [
    PERMISSIONS.DASHBOARD_VIEW,
    PERMISSIONS.ORDERS_READ,
    PERMISSIONS.ORDERS_UPDATE,
    PERMISSIONS.ORDERS_VERIFY,
    PERMISSIONS.RETURNS_MANAGE,
    PERMISSIONS.INVOICES_MANAGE,
    PERMISSIONS.COURIER_DISPATCH,
    PERMISSIONS.CUSTOMERS_READ,
  ],
  order_verification_staff: [
    PERMISSIONS.ORDERS_READ,
    PERMISSIONS.ORDERS_VERIFY,
  ],
  customer_support_staff: [
    PERMISSIONS.ORDERS_READ,
    PERMISSIONS.RETURNS_MANAGE,
    PERMISSIONS.SUPPORT_MANAGE,
    PERMISSIONS.REVIEWS_MODERATE,
    PERMISSIONS.CUSTOMERS_READ,
  ],
  product_manager: [
    PERMISSIONS.CATALOG_READ,
    PERMISSIONS.CATALOG_MANAGE,
    PERMISSIONS.REVIEWS_MODERATE,
    PERMISSIONS.SEO_MANAGE,
  ],
  inventory_manager: [
    PERMISSIONS.INVENTORY_READ,
    PERMISSIONS.INVENTORY_ADJUST,
    PERMISSIONS.WAREHOUSE_MANAGE,
    PERMISSIONS.SUPPLIER_MANAGE,
    PERMISSIONS.CATALOG_READ,
  ],
  warehouse_staff: [
    PERMISSIONS.INVENTORY_READ,
    PERMISSIONS.INVENTORY_ADJUST,
    PERMISSIONS.ORDERS_READ,
    PERMISSIONS.INVOICES_MANAGE,
  ],
  courier_manager: [
    PERMISSIONS.ORDERS_READ,
    PERMISSIONS.COURIER_CONFIG,
    PERMISSIONS.COURIER_DISPATCH,
    PERMISSIONS.INVOICES_MANAGE,
    PERMISSIONS.ADDRESS_MANAGE,
  ],
  accountant: [
    PERMISSIONS.DASHBOARD_VIEW,
    PERMISSIONS.REPORTS_VIEW,
    PERMISSIONS.REPORTS_FINANCIAL,
    PERMISSIONS.PAYMENTS_READ,
    PERMISSIONS.PAYMENTS_MANAGE,
    PERMISSIONS.ORDERS_READ,
    PERMISSIONS.RETURNS_MANAGE,
    PERMISSIONS.INVOICES_MANAGE,
  ],
  marketing_manager: [
    PERMISSIONS.DASHBOARD_VIEW,
    PERMISSIONS.MARKETING_MANAGE,
    PERMISSIONS.NOTIFICATIONS_MANAGE,
    PERMISSIONS.SEO_MANAGE,
    PERMISSIONS.CUSTOMERS_READ,
  ],
  content_manager: [
    PERMISSIONS.CMS_MANAGE,
    PERMISSIONS.SEO_MANAGE,
    PERMISSIONS.CATALOG_READ,
    PERMISSIONS.REVIEWS_MODERATE,
  ],
  vendor: [
    PERMISSIONS.CATALOG_READ,
    PERMISSIONS.INVENTORY_READ,
    PERMISSIONS.ORDERS_READ,
  ],
  customer: [],
};

export function hasPermission(
  role: UserRole,
  customPermissions: string[] = [],
  required: string
): boolean {
  if (role === 'super_admin') return true;
  const rolePerms = ROLE_DEFAULT_PERMISSIONS[role] || [];
  if (rolePerms.includes('*') || rolePerms.includes(required)) return true;
  return customPermissions.includes('*') || customPermissions.includes(required);
}
