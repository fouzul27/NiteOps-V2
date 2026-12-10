import {
    checkScannerReadiness
} from './services/scanner-readiness.service.js';

import {
    checkStorageReadiness
} from './services/storage-readiness.service.js';

import dashboardRoutes from './routes/dashboard.routes.js';
import userRoutes from './routes/user.routes.js';
import notificationRoutes from './routes/notification.routes.js';
import 'dotenv/config';
import express from 'express';
import cors from 'cors';
import helmet from 'helmet';
import cookieParser from 'cookie-parser';
import { globalLimiter } from './middleware/rate-limit.middleware.js';
import { randomUUID } from 'node:crypto';
import pool from './config/database.js';
import authRoutes from './routes/auth.routes.js';
import organizationRoutes from './routes/organization.routes.js';
import teamRoutes from './routes/team.routes.js';
import licenseRoutes from './routes/license.routes.js';
import { csrfProtection } from './middleware/csrf.middleware.js';
import { scrubLogText } from './utils/log-scrub.js';


import ticketRoutes from './routes/ticket.routes.js';
import slaRoutes from './routes/sla.routes.js';
import { serviceDeskErrorHandler } from './middleware/service-desk-error.middleware.js';

const app = express();

app.disable('x-powered-by');

const proxyHops = Number(process.env.TRUST_PROXY_HOPS || 0);

if (
    !Number.isInteger(proxyHops) ||
    proxyHops < 0 ||
    proxyHops > 5
) {
    throw new Error('Invalid TRUST_PROXY_HOPS configuration');
}

app.set('trust proxy', proxyHops === 0 ? false : proxyHops);

// With TRUST_PROXY_HOPS=0 every client behind a reverse proxy or load
// balancer looks like the proxy's own address, so the per-IP limits (requests
// and logins) are shared by the whole platform. Say so loudly.
if (proxyHops === 0 && process.env.NODE_ENV === 'production') {
    console.warn(
        'WARNING: TRUST_PROXY_HOPS=0. If this API runs behind a proxy or ' +
        'load balancer, all users share one rate-limit bucket. Set ' +
        'TRUST_PROXY_HOPS to the number of proxies in front (see ' +
        'docs/deployment-guide.md).'
    );
}

let warnedForwardedHeader = false;

app.use((req, res, next) => {
    if (
        proxyHops === 0 &&
        !warnedForwardedHeader &&
        req.headers['x-forwarded-for']
    ) {
        warnedForwardedHeader = true;
        console.warn(
            'WARNING: X-Forwarded-For received while TRUST_PROXY_HOPS=0. ' +
            'The API is behind a proxy but is not configured to trust it, ' +
            'so rate limits key on the proxy address.'
        );
    }

    next();
});

app.use(helmet());

app.use(cors({
    origin: process.env.FRONTEND_ORIGIN || 'http://localhost:3030',
    credentials: true,
    methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
    allowedHeaders: ['Content-Type', 'Authorization', 'X-CSRF-Token']
}));

app.use((req, res, next) => {
    req.requestId = randomUUID();
    res.setHeader('X-Request-ID', req.requestId);
    next();
});

// HEALTH_RATE_LIMIT_EXEMPTION
app.use('/api', (req, res, next) => {
    if (
        ['GET', 'HEAD'].includes(req.method) &&
        ['/health', '/ready'].includes(req.path)
    ) {
        return next();
    }

    return globalLimiter(req, res, next);
});
app.use(express.json({ limit: '1mb' }));
app.use(cookieParser());




app.use('/api', csrfProtection);
app.use('/api/auth', authRoutes);
app.use('/api/organizations', organizationRoutes);
app.use('/api/teams', teamRoutes);
app.use('/api/licenses', licenseRoutes);
app.use('/api/notifications', notificationRoutes);
app.use('/api/users', userRoutes);
app.use('/api/tickets', ticketRoutes, serviceDeskErrorHandler);
app.use('/api/sla', slaRoutes, serviceDeskErrorHandler);
app.use('/api/dashboard', dashboardRoutes, serviceDeskErrorHandler);
app.get('/api/health', (req, res) => {
    res.json({
        success: true,
        service: 'NiteOps Service Desk',
        version: '2.0.0',
        status: 'healthy',
        timestamp: new Date().toISOString()
    });
});

// The readiness probe fans out to the database, storage and the scanner.
// Load balancers and orchestrators poll it from many nodes, so the answer
// is shared for a few seconds instead of probing on every request.
const READY_CACHE_MS = 3000;
let readyCache = null;

app.get('/api/ready', async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');

    if (readyCache && Date.now() - readyCache.at < READY_CACHE_MS) {
        return res.status(readyCache.status).json(readyCache.body);
    }

    try {
        const [database, storage, scanner] =
            await Promise.allSettled([
                pool.query('SELECT 1'),
                checkStorageReadiness(),
                checkScannerReadiness()
            ]);

        const databaseReady =
            database.status === 'fulfilled';

        const storageReady =
            storage.status === 'fulfilled' &&
            storage.value === true;

        const scannerStatus =
            scanner.status === 'fulfilled'
                ? scanner.value
                : 'unavailable';

        const scannerReady =
            scannerStatus === 'connected' ||
            (
                scannerStatus === 'disabled' &&
                process.env.NODE_ENV !== 'production'
            );

        const ready =
            databaseReady &&
            storageReady &&
            scannerReady;

        const status = ready ? 200 : 503;

        // The endpoint is unauthenticated, so it only says whether the
        // service can take traffic. Which dependency failed goes to the log.
        const body = {
            success: ready,
            status: ready ? 'ready' : 'unavailable'
        };

        if (!ready) {
            console.warn({
                event: 'readiness_failed',
                database: databaseReady,
                storage: storageReady,
                scanner: scannerStatus
            });
        }

        readyCache = { at: Date.now(), status, body };

        res.status(status).json(body);

    } catch {
        res.status(503).json({
            success: false,
            status: 'unavailable'
        });
    }
});

app.use((req, res) => {
    res.status(404).json({
        success: false,
        message: 'Endpoint not found',
        requestId: req.requestId
    });
});

app.use((error, req, res, next) => {
    if (res.headersSent) {
        return next(error);
    }

    const status = error.type === 'entity.parse.failed'
        ? 400
        : error.type === 'entity.too.large'
            ? 413
            : 500;

    console.error({
        requestId: req.requestId,
        method: req.method,
        path: req.path,
        errorType: error.name,
        status,
        // Server-side only. Never sent to the client.
        ...(status >= 500 && {
            message: scrubLogText(error.message),
            stack: scrubLogText(error.stack)
        })
    });

    res.status(status).json({
        success: false,
        message: status === 400
            ? 'Invalid JSON request'
            : status === 413
                ? 'Request body too large'
                : 'Internal server error',
        requestId: req.requestId
    });
});

export default app;
