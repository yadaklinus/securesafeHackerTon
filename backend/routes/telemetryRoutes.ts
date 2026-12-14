import express from 'express';
import { getDashboardOverview, getTaxLedgerSummary } from '@/api/v1/telemetry/telemetryController';
import { authMiddleware, requireRole } from '@/middleware/authMiddleware';

const router = express.Router();

router.use(authMiddleware);
router.use(requireRole(['ADMIN', 'SUPER_ADMIN', 'SMART_USER']));

router.get('/overview', getDashboardOverview);
router.get('/tax-ledger', getTaxLedgerSummary);

export default router;
