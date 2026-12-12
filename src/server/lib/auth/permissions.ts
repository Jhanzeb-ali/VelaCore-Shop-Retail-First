import type { Response, NextFunction } from 'express';
import type { AuthRequest } from '../../auth-middleware.ts';

export type UserRole = 'owner' | 'seller';

export type Permission =
  | 'pos:sell'
  | 'products:read'
  | 'products:manage'
  | 'categories:manage'
  | 'inventory:manage'
  | 'purchases:manage'
  | 'orders:read_all'
  | 'orders:read_own'
  | 'orders:cancel'
  | 'invoices:read_all'
  | 'invoices:read_own'
  | 'returns:process'
  | 'returns:read_all'
  | 'returns:read_own'
  | 'refunds:process'
  | 'customers:manage'
  | 'reports:sales'
  | 'reports:profit_loss'
  | 'expenses:manage'
  | 'accounting:manage'
  | 'sellers:manage'
  | 'audit_logs:read'
  | 'settings:manage'
  | 'security:manage'
  | 'backups:export'
  | 'backups:restore'
  | 'notifications:read'
  | 'notifications:preferences'
  | 'notifications:manage_business'
  | 'automation:run';

const OWNER_PERMISSIONS = new Set<Permission>([
  'pos:sell',
  'products:read',
  'products:manage',
  'categories:manage',
  'inventory:manage',
  'purchases:manage',
  'orders:read_all',
  'orders:read_own',
  'orders:cancel',
  'invoices:read_all',
  'invoices:read_own',
  'returns:process',
  'returns:read_all',
  'returns:read_own',
  'refunds:process',
  'customers:manage',
  'reports:sales',
  'reports:profit_loss',
  'expenses:manage',
  'accounting:manage',
  'sellers:manage',
  'audit_logs:read',
  'settings:manage',
  'security:manage',
  'backups:export',
  'backups:restore',
  'notifications:read',
  'notifications:preferences',
  'notifications:manage_business',
  'automation:run',
]);

const SELLER_PERMISSIONS = new Set<Permission>([
  'pos:sell',
  'products:read',
  'orders:read_own',
  'invoices:read_own',
  'returns:process',
  'returns:read_own',
  'refunds:process',
  'customers:manage',
  'notifications:read',
  'notifications:preferences',
]);

export function hasPermission(role: UserRole, permission: Permission): boolean {
  return role === 'owner' ? OWNER_PERMISSIONS.has(permission) : SELLER_PERMISSIONS.has(permission);
}

export function requirePermission(permission: Permission) {
  return (req: AuthRequest, res: Response, next: NextFunction): void => {
    if (!req.authUser) {
      res.status(401).json({
        success: false,
        error: { code: 'UNAUTHORIZED', message: 'Authentication required' },
      });
      return;
    }
    if (!hasPermission(req.authUser.role, permission)) {
      res.status(403).json({
        success: false,
        error: {
          code: 'FORBIDDEN',
          message: 'Forbidden: Your account role does not permit this operation',
        },
      });
      return;
    }
    next();
  };
}
