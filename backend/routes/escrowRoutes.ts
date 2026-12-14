import express from 'express';
import {
    createEscrow,
    parseAndCreateEscrow,
    releaseEscrow,
    getEscrow,
    listEscrows
} from '@/api/v1/escrow/escrowController';
import { authMiddleware } from '@/middleware/authMiddleware';

const router = express.Router();

router.use(authMiddleware);

router.post('/', createEscrow);
router.post('/parse', parseAndCreateEscrow);
router.post('/:reference/release', releaseEscrow);
router.get('/', listEscrows);
router.get('/:reference', getEscrow);

export default router;
