import express from 'express';
import {
    markDispatched,
    markRiderArrived,
    raiseDispute,
    submitDisputeEvidence,
    resolveDispute,
    listDisputes
} from '@/api/v1/dispute/disputeController';
import { authMiddleware, requireRole } from '@/middleware/authMiddleware';

const router = express.Router();

router.use(authMiddleware);

router.post('/deals/:reference/dispatch', markDispatched);
router.post('/deals/:reference/rider-arrived', markRiderArrived);
router.post('/deals/:reference/evidence', submitDisputeEvidence);
router.post('/', raiseDispute);
router.get('/', listDisputes);
router.post('/:id/resolve', requireRole(['ADMIN', 'SUPER_ADMIN']), resolveDispute);

export default router;
