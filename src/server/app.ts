import express from 'express';
import { TursoConfigError } from '../db/turso.ts';
import authRoutes from './routes/auth.ts';
import productRoutes from './routes/products.ts';
import inventoryRoutes from './routes/inventory.ts';
import customerRoutes from './routes/customers.ts';
import orderRoutes from './routes/orders.ts';
import returnRoutes from './routes/returns.ts';
import invoiceRoutes from './routes/invoices.ts';
import reportRoutes from './routes/reports.ts';
import analyticsRoutes from './routes/analytics.ts';
import expenseRoutes from './routes/expenses.ts';
import accountingRoutes from './routes/accounting.ts';
import adminRoutes from './routes/admin.ts';
import notificationRoutes from './routes/notifications.ts';
import systemRoutes from './routes/system.ts';

export interface CreateVelaCoreAppOptions {
  isProduction?: boolean;
}

/**
 * Builds the configured VelaCore Express application with all security headers,
 * middleware, all 14 REST API routers, 404 handler, and safe global error handler.
 * Used identically by `server.ts` and Phase E HTTP End-to-End integration tests.
 */
export function createVelaCoreApp(options: CreateVelaCoreAppOptions = {}): express.Express {
  const isProduction = options.isProduction ?? process.env.NODE_ENV === 'production';
  const app = express();

  app.disable('x-powered-by');
  app.set('trust proxy', 1);

  // Global security response headers (preserving embedded iframe compatibility)
  app.use((req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
    res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
    res.setHeader('X-DNS-Prefetch-Control', 'off');

    const scriptSrc = isProduction
      ? "script-src 'self' 'unsafe-inline' https://apis.google.com https://www.gstatic.com"
      : "script-src 'self' 'unsafe-inline' 'unsafe-eval' https://apis.google.com https://www.gstatic.com";

    res.setHeader(
      'Content-Security-Policy',
      [
        "default-src 'self'",
        scriptSrc,
        "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
        "font-src 'self' https://fonts.gstatic.com data:",
        "img-src 'self' data: blob: https:",
        "connect-src 'self' https://*.googleapis.com https://*.firebaseio.com https://identitytoolkit.googleapis.com https://securetoken.googleapis.com wss:",
        "frame-src 'self' https://*.firebaseapp.com https://accounts.google.com",
        "object-src 'none'",
        "base-uri 'self'",
      ].join('; ')
    );

    // Prevent intermediate caching of API responses (public product/logo asset handler explicitly overrides when permitted)
    if (req.path.startsWith('/api/')) {
      res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, private');
      res.setHeader('Pragma', 'no-cache');
    }

    next();
  });

  app.use(express.json({ limit: '4mb' }));

  // Health check
  app.get('/api/health', (_req, res) => {
    res.json({ status: 'ok', app: 'VelaCore', timezone: 'Asia/Karachi', currency: 'PKR' });
  });

  // Mount API routes
  app.use('/api/auth', authRoutes);
  app.use('/api', productRoutes);
  app.use('/api', inventoryRoutes);
  app.use('/api', customerRoutes);
  app.use('/api', orderRoutes);
  app.use('/api', returnRoutes);
  app.use('/api', invoiceRoutes);
  app.use('/api', reportRoutes);
  app.use('/api', analyticsRoutes);
  app.use('/api', expenseRoutes);
  app.use('/api', accountingRoutes);
  app.use('/api', adminRoutes);
  app.use('/api', notificationRoutes);
  app.use('/api', systemRoutes);

  // 404 handler for unknown /api routes
  app.use('/api', (_req, res) => {
    res.status(404).json({
      success: false,
      error: { code: 'NOT_FOUND', message: 'API endpoint not found' },
    });
  });

  // Safe global error handler (never expose internal stack traces)
  app.use(
    (
      err: unknown,
      _req: express.Request,
      res: express.Response,
      _next: express.NextFunction
    ) => {
      if (err instanceof SyntaxError && 'status' in err && (err as { status?: number }).status === 400) {
        res.status(400).json({
          success: false,
          error: { code: 'INVALID_JSON', message: 'Malformed JSON request body' },
        });
        return;
      }
      if (err instanceof TursoConfigError) {
        if (!res.headersSent) {
          res.status(err.statusCode).json({
            success: false,
            error: { code: err.code, message: err.message },
          });
        }
        return;
      }
      console.error('Unhandled Express error:', err);
      if (!res.headersSent) {
        res.status(500).json({
          success: false,
          error: { code: 'INTERNAL_ERROR', message: 'An unexpected server error occurred' },
        });
      }
    }
  );

  return app;
}
