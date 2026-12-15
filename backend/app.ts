import express, { Request, Response, NextFunction, Application } from 'express';
import path from 'path';
import cors from 'cors';
import helmet from 'helmet';
import compression from 'compression';
import morgan from 'morgan';
import { globalLimiter } from '@/middleware/rateLimiters';
import { correlationMiddleware } from '@/lib/logger';
import { buildWebUrl } from '@/lib/magicLink';
import authRouter from '@/routes/authRoutes';
import vendorRouter from '@/routes/vendorRoutes';
import forensicsRouter from '@/routes/forensicsRoutes';
import escrowRouter from '@/routes/escrowRoutes';
import disputeRouter from '@/routes/disputeRoutes';
import telemetryRouter from '@/routes/telemetryRoutes';
import webhookRouter from '@/routes/webhookRoutes';

const app: Application = express();

app.set('trust proxy', 1);

app.use(correlationMiddleware);
app.use(compression());
app.use(morgan(process.env.NODE_ENV === 'production' ? 'tiny' : 'dev'));

app.use(helmet());
app.use(cors({
    origin: (process.env.ALLOWED_ORIGINS || '').split(',').map(o => o.trim()),
    methods: ['GET', 'POST', 'PUT', 'DELETE', 'PATCH'],
    allowedHeaders: ['Content-Type', 'Authorization', 'x-idempotency-key'],
    credentials: true,
}));

app.use(express.json({
    limit: '10mb',
    verify: (req: any, _res: Response, buf: Buffer) => {
        if (req.originalUrl && req.originalUrl.includes('/webhook')) {
            req.rawBody = buf;
        }
    }
}));
app.use(express.urlencoded({ extended: true, limit: '10mb' }));

app.use((req, res, next) => {
    if (req.path.includes('/webhook')) return next();
    return globalLimiter(req, res, next);
});

app.get('/health', (_req: Request, res: Response) => {
    const memory = process.memoryUsage();
    res.status(200).json({
        status: 'OK',
        service: 'SecureShip API',
        uptime: `${Math.floor(process.uptime())}s`,
        memoryUsageMB: Math.round(memory.rss / 1024 / 1024)
    });
});

// Legacy 1-Tap Order Board URLs now live on the web app. Keep this redirect so
// links already sent on WhatsApp still open the current frontend board.
app.use('/v-assets', express.static(path.join(__dirname, 'public', 'board')));
app.get('/v/:token', (req: Request, res: Response) => {
    return res.redirect(302, buildWebUrl(`/v/${encodeURIComponent(String(req.params.token))}`));
});

// SecureShip API v1 Routes
app.use('/api/v1/auth', authRouter);
app.use('/api/v1/vendor', vendorRouter);
app.use('/api/v1/forensics', forensicsRouter);
app.use('/api/v1/escrow', escrowRouter);
app.use('/api/v1/dispute', disputeRouter);
app.use('/api/v1/telemetry', telemetryRouter);
app.use('/api/v1/webhook', webhookRouter);

app.use((err: any, req: Request, res: Response, _next: NextFunction) => {
    console.error(`[ERROR] ${req.method} ${req.path}: ${err.message}`, err.stack);
    const isProduction = process.env.NODE_ENV === 'production';
    const status = err.status || 500;

    res.status(status).json({
        status: 'ERROR',
        message: (isProduction && status === 500 && !err.isOperational)
            ? 'An internal server error occurred.'
            : err.message,
        ...(!isProduction && { stack: err.stack })
    });
});

export default app;
