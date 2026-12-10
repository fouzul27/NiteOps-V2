import multer from 'multer';

import {
    ATTACHMENT_LIMITS
} from '../config/attachment.config.js';

const MAX_CONCURRENT_UPLOADS = 4;
const UPLOAD_PARSE_TIMEOUT_MS = 120000;
const MAX_BATCH_BYTES = ATTACHMENT_LIMITS.maxBatchBytes;

let activeUploads = 0;

const batchBytes = Symbol('attachmentBatchBytes');
const pendingBuffers = Symbol('attachmentPendingBuffers');

const boundedStorage = {
    _handleFile(req, file, callback) {
        let chunks = [];
        let size = 0;
        let completed = false;

        function discard() {
            chunks = [];
        }

        req[pendingBuffers].add(discard);

        function finish(error, result) {
            if (completed) return;
            completed = true;
            discard();
            req[pendingBuffers].delete(discard);
            callback(error, result);
        }

        file.stream.on('data', chunk => {
            if (completed) return;

            req[batchBytes] += chunk.length;
            size += chunk.length;

            if (req[batchBytes] > MAX_BATCH_BYTES) {
                const error = new Error(
                    'Combined attachment size exceeded'
                );

                error.code = 'BATCH_TOO_LARGE';

                return finish(error);
            }

            chunks.push(chunk);
        });

        file.stream.once('error', error => {
            finish(error);
        });

        file.stream.once('end', () => {
            if (completed) return;

            finish(null, {
                buffer: Buffer.concat(chunks, size),
                size
            });
        });
    },

    _removeFile(req, file, callback) {
        delete file.buffer;
        callback(null);
    }
};

const parser = multer({
    storage: boundedStorage,
    limits: {
        fileSize: ATTACHMENT_LIMITS.maxFileBytes,
        files: ATTACHMENT_LIMITS.maxFilesPerUpload,
        fields: 2,
        fieldSize: 1024,
        fieldNameSize: 50,
        parts: 7,
        headerPairs: 100
    }
}).array(
    'files',
    ATTACHMENT_LIMITS.maxFilesPerUpload
);

export function uploadAttachments(req, res, next) {
    if (!req.is('multipart/form-data')) {
        return res.status(415).json({
            success: false,
            code: 'MULTIPART_REQUIRED'
        });
    }

    if (activeUploads >= MAX_CONCURRENT_UPLOADS) {
        res.setHeader('Retry-After', '5');

        return res.status(503).json({
            success: false,
            code: 'UPLOAD_BUSY'
        });
    }

    const contentLength = Number(
        req.headers['content-length']
    );

    if (contentLength > MAX_BATCH_BYTES + 65536) {
        return res.status(413).json({
            success: false,
            code: 'BATCH_TOO_LARGE'
        });
    }

    activeUploads++;
    req[batchBytes] = 0;
    req[pendingBuffers] = new Set();

    let released = false;
    let parseTimer;

    function release() {
        if (released) return;
        released = true;
        clearTimeout(parseTimer);
        activeUploads--;
    }

    // ATTACHMENT_UPLOAD_LIFECYCLE_V2
    let parsing = true;
    let processing = false;

    res.once('finish', () => {
        if (!parsing && !processing) {
            release();
        }
    });

    res.once('close', () => {
        if (!parsing && !processing) {
            release();
        }
    });

    req.completeAttachmentUpload = () => {
        processing = false;
        release();
    };

    // ATTACHMENT_PARSE_DEADLINE_V1
    parseTimer = setTimeout(() => {
        if (!parsing || released) return;

        req.destroy(Object.assign(
            new Error('Attachment upload deadline exceeded'),
            { code: 'UPLOAD_TIMEOUT' }
        ));
    }, UPLOAD_PARSE_TIMEOUT_MS);

    parseTimer.unref();

    parser(req, res, error => {
        parsing = false;
        clearTimeout(parseTimer);

        if (req.aborted || req.destroyed && !req.complete ||
            res.destroyed) {

            for (const discard of req[pendingBuffers]) {
                discard();
            }

            req[pendingBuffers].clear();

            for (const file of req.files || []) {
                delete file.buffer;
            }

            release();
            return;
        }
        if (error) {
            const oversized =
                error.code === 'LIMIT_FILE_SIZE' ||
                error.code === 'BATCH_TOO_LARGE';

            return res.status(oversized ? 413 : 400).json({
                success: false,
                code: error.code === 'BATCH_TOO_LARGE'
                    ? 'BATCH_TOO_LARGE'
                    : oversized
                        ? 'FILE_TOO_LARGE'
                        : 'INVALID_MULTIPART_UPLOAD'
            });
        }

        const files = req.files || [];

        if (!files.length) {
            return res.status(400).json({
                success: false,
                code: 'FILES_REQUIRED'
            });
        }

        const totalBytes = files.reduce(
            (sum, file) => sum + file.size,
            0
        );

        if (totalBytes > MAX_BATCH_BYTES) {
            return res.status(413).json({
                success: false,
                code: 'BATCH_TOO_LARGE'
            });
        }

        processing = true;
        next();
    });
}
