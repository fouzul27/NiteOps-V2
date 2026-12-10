import {
    startAttachmentRecoveryWorker,
    stopAttachmentRecoveryWorker
} from './workers/attachment-recovery.worker.js';

import {
    checkScannerReadiness
} from './services/scanner-readiness.service.js';

import {
    checkStorageReadiness
} from './services/storage-readiness.service.js';

import {
    startRateLimitCleanup,
    stopRateLimitCleanup
} from './workers/rate-limit-cleanup.worker.js';
import 'dotenv/config';
import app from './app.js';
import { assertMfaConfiguration } from './services/mfa.service.js';
import pool from './config/database.js';

import {
    startLicenseNotificationWorker,
    stopLicenseNotificationWorker
} from './workers/license-notification.worker.js';

import {
    startSlaMonitorWorker,
    stopSlaMonitorWorker
} from './workers/sla-monitor.worker.js';

const PORT = Number(process.env.PORT || 5000);
const HOST = process.env.HOST || '127.0.0.1';

async function startServer() {
    try {

        const recoverySetting =
            process.env.ATTACHMENT_RECOVERY_ENABLED ??
            (
                process.env.NODE_ENV === 'production'
                    ? 'true'
                    : 'false'
            );

        if (
            recoverySetting !== 'true' &&
            recoverySetting !== 'false'
        ) {

            throw Object.assign(
                new Error('Invalid attachment recovery configuration'),
                { code: 'INVALID_RECOVERY_CONFIGURATION' }
            );
        }

        const recoveryEnabled =
            recoverySetting === 'true';

        // Enforced MFA without an encryption key would lock administrators
        // out, so refuse to start instead.
        assertMfaConfiguration();

        await pool.query('SELECT 1');

        console.log('PostgreSQL connected successfully');

        const storageReady =
            await checkStorageReadiness({ force: true });

        if (!storageReady) {
            const error = new Error(
                'Attachment storage initialization failed'
            );

            error.code = 'STORAGE_UNAVAILABLE';

            throw error;
        }

        console.log('Attachment storage initialized successfully');

        const scannerStatus =
            await checkScannerReadiness({
                force: true
            });

        const scannerReady =
            scannerStatus === 'connected' ||
            (
                scannerStatus === 'disabled' &&
                process.env.NODE_ENV !== 'production'
            );

        if (!scannerReady) {

            const error = new Error(
                'Malware scanner initialization failed'
            );

            error.code = 'SCANNER_UNAVAILABLE';

            throw error;
        }

        console.log(
            'Malware scanner status:',
            scannerStatus
        );

        let shuttingDown = false;

        const server = app.listen(PORT, HOST, (error) => {
            if (error) return;
            if (shuttingDown) return;

            console.log('================================');
            console.log('NiteOps Service Desk V2');
            console.log(`Server: http://localhost:${PORT}`);
            console.log(`Environment: ${process.env.NODE_ENV || 'development'}`);
            console.log('================================');

            startLicenseNotificationWorker();
            startSlaMonitorWorker();
            startRateLimitCleanup();

            if (recoveryEnabled) {

                startAttachmentRecoveryWorker();

            } else {

                console.log(
                    '[Attachment Recovery] Worker disabled by configuration'
                );
            }
        });

        async function shutdown(signal, exitCode = 0) {
            if (shuttingDown) return;

            shuttingDown = true;

            console.log(
                `${signal} received. Shutting down...`
            );

            const timeout = setTimeout(() => {
                console.error('Graceful shutdown timed out');
                process.exit(1);
            }, 60000);

            timeout.unref();

            try {
                const closeServer = new Promise(
                    (resolve, reject) => {
                        server.close(error => {
                            if (
                                error &&
                                error.code !== 'ERR_SERVER_NOT_RUNNING'
                            ) {
                                reject(error);
                            } else {
                                resolve();
                            }
                        });
                    }
                );

                await Promise.all([
                    closeServer,
                    stopLicenseNotificationWorker(),
                    stopSlaMonitorWorker(),
                    stopRateLimitCleanup(),
                    stopAttachmentRecoveryWorker()
                ]);

                await pool.end();

                console.log('PostgreSQL pool closed');
                console.log('Graceful shutdown completed');

                clearTimeout(timeout);

                process.exit(exitCode);

            } catch (error) {
                console.error(
                    'Shutdown failed:',
                    error.code || error.name
                );

                clearTimeout(timeout);

                process.exit(1);
            }
        }

        server.on('error', error => {
            console.error('Server error:', error.code);

            void shutdown('SERVER_ERROR', 1);
        });

        process.on('SIGINT', () => {
            void shutdown('SIGINT');
        });

        process.on('SIGTERM', () => {
            void shutdown('SIGTERM');
        });

    } catch (error) {
        console.error(
            'Server startup failed:',
            error.code || error.name
        );

        await Promise.all([
            stopLicenseNotificationWorker(),
            stopSlaMonitorWorker(),
            stopRateLimitCleanup(),
            stopAttachmentRecoveryWorker()
        ]);
        await pool.end();

        process.exit(1);
    }
}

startServer();
