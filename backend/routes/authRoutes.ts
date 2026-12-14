import express from 'express';
import { register, login, refresh, logout, me, setUsername, changePhone } from '@/api/v1/auth/authController';
import { authMiddleware } from '@/middleware/authMiddleware';
import { authLimiter, refreshLimiter } from '@/middleware/rateLimiters';

const router = express.Router();

router.post('/register', authLimiter, register);
router.post('/login', authLimiter, login);
router.post('/refresh', refreshLimiter, refresh);
router.post('/logout', authMiddleware, logout);
router.get('/me', authMiddleware, me);
router.patch('/username', authMiddleware, setUsername);
router.post('/change-phone', authMiddleware, changePhone);

export default router;
