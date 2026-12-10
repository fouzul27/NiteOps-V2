
import 'dotenv/config';

const SAFE_METHODS = new Set([
    'GET',
    'HEAD',
    'OPTIONS'
]);

export function csrfProtection(req, res, next) {
    if (SAFE_METHODS.has(req.method)) {
        return next();
    }

    const allowedOrigin =
        process.env.FRONTEND_ORIGIN ||
        'http://localhost:3030';

    const origin = req.get('Origin');
    const referer = req.get('Referer');
    const fetchSite = req.get('Sec-Fetch-Site');

    if (fetchSite === 'cross-site') {
        return res.status(403).json({
            success: false,
            code: 'CSRF_BLOCKED',
            message: 'Cross-site request denied'
        });
    }

    let requestOrigin = origin;

    if (!requestOrigin && referer) {
        try {
            requestOrigin = new URL(referer).origin;
        } catch {
            return res.status(403).json({
                success: false,
                code: 'CSRF_BLOCKED',
                message: 'Invalid request origin'
            });
        }
    }

    if (requestOrigin !== allowedOrigin) {
        return res.status(403).json({
            success: false,
            code: 'CSRF_BLOCKED',
            message: 'Request origin not allowed'
        });
    }

    next();
}
