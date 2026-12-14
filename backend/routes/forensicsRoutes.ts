import express from 'express';
import {
    scanUrl,
    scanReceipt,
    scanFile,
    checkIndicator,
    reportScammer,
    listRecentReports
} from '@/api/v1/forensics/forensicsController';
import { authMiddleware } from '@/middleware/authMiddleware';

const router = express.Router();

// Pre-payment scam checks (available to authenticated clients & internal bot/dashboard)
router.post('/scan-url', scanUrl);
router.post('/scan-receipt', scanReceipt);
router.post('/scan-file', scanFile);
router.post('/check-indicator', checkIndicator);
router.get('/reports/recent', authMiddleware, listRecentReports);
router.post('/report', authMiddleware, reportScammer);

export default router;
