import express from 'express';
import {
    onboardVendor,
    verifyVendorIdentity,
    getVendorTrust,
    getMagicOrderBoard,
    boardDispatchOrder,
    boardRiderArrived
} from '@/api/v1/vendor/vendorController';
import { authMiddleware } from '@/middleware/authMiddleware';

const router = express.Router();

// Public trust badge & 1-tap magic order board
router.get('/trust/:vendorCode', getVendorTrust);
router.get('/board/:token', getMagicOrderBoard);
router.post('/board/:token/orders/:reference/dispatch', boardDispatchOrder);
router.post('/board/:token/orders/:reference/arrived', boardRiderArrived);

// Protected vendor onboarding & KYC
router.post('/onboard', authMiddleware, onboardVendor);
router.post('/verify-identity', authMiddleware, verifyVendorIdentity);

export default router;
