import type { NextRequest } from 'next/server';
import { desc, eq } from 'drizzle-orm';
import { getRuntimeDb, getRuntimeTables } from '@velacore/db/runtime.ts';
import {
  authenticateRequest,
  handleApiError,
  jsonOk,
} from '../../../lib/api/index.ts';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET(req: NextRequest) {
  try {
    const auth = await authenticateRequest(req, { checkCsrf: false });
    if (!auth.ok) return auth.response;

    const db = getRuntimeDb();
    const { customers, payments, users } = getRuntimeTables();
    const typeFilter = String(req.nextUrl.searchParams.get('type') || 'all');

    const rows = await db
      .select({
        id: payments.id,
        paymentNumber: payments.paymentNumber,
        referenceType: payments.referenceType,
        referenceId: payments.referenceId,
        orderId: payments.orderId,
        returnId: payments.returnId,
        customerName: customers.name,
        paymentMethod: payments.paymentMethod,
        transactionType: payments.transactionType,
        amountPaisa: payments.amountPaisa,
        sellerId: payments.sellerId,
        sellerName: users.fullName,
        notes: payments.notes,
        createdAt: payments.createdAt,
      })
      .from(payments)
      .leftJoin(customers, eq(payments.customerId, customers.id))
      .leftJoin(users, eq(payments.sellerId, users.id))
      .orderBy(desc(payments.createdAt))
      .limit(300);

    const filtered = rows.filter((r) => {
      if (auth.auth.user.role === 'seller' && r.sellerId !== auth.auth.user.id) return false;
      if (typeFilter !== 'all' && r.transactionType !== typeFilter) return false;
      return true;
    });

    return jsonOk({ payments: filtered });
  } catch (error) {
    return handleApiError('Next.js GET /api/payments error:', error, {
      fallbackMessage: 'Failed to load payment ledger',
      style: 'legacy',
      omitCodeInLegacy: true,
    });
  }
}
