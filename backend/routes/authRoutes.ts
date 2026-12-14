import express from 'express';
import {
    register,
    login,
    refresh,
    logout,
    me,
    setUsername,
    changePhone,
    updateProfile,
    setupPin,
    requestMagicLink,
    consumeMagicLink
} from '@/api/v1/auth/authController';
import { authMiddleware } from '@/middleware/authMiddleware';
import { authLimiter, refreshLimiter, magicLinkLimiter } from '@/middleware/rateLimiters';

const router = express.Router();

// Auth responses can carry session cookies or account data; never cache them.
router.use((_req, res, next) => {
    res.set('Cache-Control', 'no-store');
    res.set('Pragma', 'no-cache');
    next();
});

router.post('/register', authLimiter, register);
router.post('/login', authLimiter, login);
router.post('/refresh', refreshLimiter, refresh);
router.post('/logout', logout);
router.get('/me', authMiddleware, me);
router.patch('/profile', authMiddleware, updateProfile);
router.patch('/username', authMiddleware, setUsername);
router.post('/change-phone', authMiddleware, changePhone);
router.post('/pin/setup', authLimiter, setupPin);

// Passwordless WhatsApp magic-link login
router.post('/magic/request', magicLinkLimiter, requestMagicLink);
router.post('/magic/consume', authLimiter, consumeMagicLink);

export default router;
