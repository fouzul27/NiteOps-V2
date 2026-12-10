import {
    malwareScanner
} from './malware-scanner.service.js';

const SUCCESS_TTL = 15000;
const FAILURE_TTL = 5000;

let cached = null;
let pending = null;

export async function checkScannerReadiness(
    { force = false } = {}
) {

    if (pending) {
        return pending;
    }

    if (
        !force &&
        cached &&
        cached.expiresAt > Date.now()
    ) {
        return cached.status;
    }

    pending = (async () => {

        try {

            const result =
                await malwareScanner.initialize();

            if (
                !['connected', 'disabled']
                    .includes(result.status)
            ) {
                throw new Error(
                    'Invalid scanner readiness response'
                );
            }

            cached = {
                status: result.status,
                expiresAt: Date.now() + SUCCESS_TTL
            };

            return cached.status;

        } catch (error) {

            cached = {
                status: 'unavailable',
                expiresAt: Date.now() + FAILURE_TTL
            };

            console.error(
                'Malware scanner unavailable',
                {
                    code: error.code ||
                        'SCANNER_UNAVAILABLE'
                }
            );

            return cached.status;

        } finally {

            pending = null;
        }
    })();

    return pending;
}
