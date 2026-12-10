import path from 'node:path';

import { TextDecoder } from 'node:util';

import { z } from 'zod';

import {
    ATTACHMENT_LIMITS,
    ALLOWED_ATTACHMENT_TYPES
} from '../config/attachment.config.js';


function attachmentError(code, message) {

    const error = new Error(message);

    error.code = code;

    return error;
}


export const attachmentIdSchema = z.strictObject({

    id: z.uuid()
});


export const attachmentUploadSchema = z.strictObject({

    messageId: z.uuid().nullable().optional(),

    visibility: z.enum([
        'public',
        'internal'
    ]).default('public')
});


export function validateAttachmentFilename(filename) {

    if (
        typeof filename !== 'string' ||
        filename.length === 0
    ) {

        throw attachmentError(
            'INVALID_FILENAME',
            'A valid filename is required'
        );
    }

    const normalized = filename.normalize('NFC');

    if (
        Buffer.byteLength(normalized, 'utf8') >
            ATTACHMENT_LIMITS.maxFilenameBytes ||

        normalized !== normalized.trim() ||

        normalized.startsWith('.') ||

        normalized.endsWith('.') ||

        normalized.includes('..') ||

        // Control characters are deliberately rejected in file names.
        // eslint-disable-next-line no-control-regex
        /[<>:"/\\|?*\u0000-\u001F\u007F]/u.test(
            normalized
        ) ||

        /[\u202A-\u202E\u2066-\u2069]/u.test(
            normalized
        )
    ) {

        throw attachmentError(
            'INVALID_FILENAME',
            'Unsafe attachment filename'
        );
    }

    const base = normalized.split('.')[0].trimEnd();

    if (
        /^(CON|PRN|AUX|NUL|COM[1-9¹²³]|LPT[1-9¹²³])$/i
            .test(base)
    ) {

        throw attachmentError(
            'INVALID_FILENAME',
            'Reserved filename is not allowed'
        );
    }

    const extension =
        path.extname(normalized).toLowerCase();

    if (
        !Object.hasOwn(
            ALLOWED_ATTACHMENT_TYPES,
            extension
        )
    ) {

        throw attachmentError(
            'FILE_TYPE_NOT_ALLOWED',
            'Attachment file type is not allowed'
        );
    }

    return {
        filename: normalized,
        extension
    };
}


// Bytes tolerated after a JPEG end marker or a WebP RIFF chunk.
const TRAILING_BYTES_ALLOWED = 512;

function startsWithBytes(buffer, bytes) {

    const signature = Buffer.from(bytes);

    return (
        buffer.length >= signature.length &&
        buffer.subarray(0, signature.length)
            .equals(signature)
    );
}


function isSafeText(buffer) {

    try {

        const text = new TextDecoder(
            'utf-8',
            { fatal: true }
        ).decode(buffer);

        if (
            // Text uploads must not contain control characters (tab, LF and
            // CR are allowed); matching them is the whole point of this check.
            // eslint-disable-next-line no-control-regex
            /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/u
                .test(text)
        ) {

            return false;
        }

        return true;

    } catch {

        return false;
    }
}


function matchesFileContent(buffer, extension) {

    switch (extension) {

        case '.png':

            return (
                buffer.length >= 33 &&

                startsWithBytes(buffer, [
                    0x89, 0x50, 0x4E, 0x47,
                    0x0D, 0x0A, 0x1A, 0x0A
                ]) &&

                buffer.toString('ascii', 12, 16) ===
                    'IHDR'
            );

        case '.jpg':
        case '.jpeg':

            return (
                buffer.length >= 4 &&

                startsWithBytes(buffer, [
                    0xFF, 0xD8, 0xFF
                ]) &&

                // Cameras and editors may append a few bytes after the
                // end-of-image marker. Look for it in a bounded tail.
                buffer.subarray(
                    Math.max(0, buffer.length - TRAILING_BYTES_ALLOWED - 2)
                ).includes(Buffer.from([0xFF, 0xD9]))
            );

        case '.webp':

            return (
                buffer.length >= 16 &&

                buffer.toString('ascii', 0, 4) ===
                    'RIFF' &&

                buffer.toString('ascii', 8, 12) ===
                    'WEBP' &&

                // The declared RIFF size must fit inside the file, with
                // at most a small tail of padding after it.
                buffer.readUInt32LE(4) + 8 <= buffer.length &&
                buffer.length - (buffer.readUInt32LE(4) + 8) <=
                    TRAILING_BYTES_ALLOWED &&

                ['VP8 ', 'VP8L', 'VP8X'].includes(
                    buffer.toString('ascii', 12, 16)
                )
            );

        case '.pdf':

            return (
                /^%PDF-[12]\.\d/.test(
                    buffer.toString('ascii', 0, 8)
                ) &&

                buffer.subarray(-1024)
                    .toString('latin1')
                    .trimEnd()
                    .endsWith('%%EOF')
            );

        case '.txt':
        case '.csv':
        case '.log':

            return isSafeText(buffer);

        default:

            return false;
    }
}


export function validateAttachmentFile(file) {

    if (
        !file ||
        typeof file !== 'object' ||
        !Buffer.isBuffer(file.buffer)
    ) {

        throw attachmentError(
            'INVALID_FILE',
            'Invalid attachment data'
        );
    }

    const sizeBytes = file.buffer.length;

    if (sizeBytes === 0) {

        throw attachmentError(
            'EMPTY_FILE',
            'Empty attachments are not allowed'
        );
    }

    if (
        sizeBytes >
        ATTACHMENT_LIMITS.maxFileBytes
    ) {

        throw attachmentError(
            'FILE_TOO_LARGE',
            'Attachment exceeds the maximum file size'
        );
    }

    const {
        filename,
        extension
    } = validateAttachmentFilename(
        file.originalname
    );

    const expectedMimeType =
        ALLOWED_ATTACHMENT_TYPES[extension];

    const suppliedMimeType =
        typeof file.mimetype === 'string'
            ? file.mimetype.toLowerCase().trim()
            : '';

    if (suppliedMimeType !== expectedMimeType) {

        throw attachmentError(
            'MIME_TYPE_MISMATCH',
            'Attachment MIME type does not match its extension'
        );
    }

    if (
        !matchesFileContent(
            file.buffer,
            extension
        )
    ) {

        throw attachmentError(
            'INVALID_FILE_CONTENT',
            'Attachment content does not match its declared type'
        );
    }

    return {

        originalFilename: filename,

        extension,

        mimeType: expectedMimeType,

        sizeBytes,

        buffer: file.buffer
    };
}


export function validateAttachmentBatch(files) {

    if (
        !Array.isArray(files) ||
        files.length === 0
    ) {

        throw attachmentError(
            'INVALID_FILE_BATCH',
            'At least one attachment is required'
        );
    }

    if (
        files.length >
        ATTACHMENT_LIMITS.maxFilesPerUpload
    ) {

        throw attachmentError(
            'TOO_MANY_FILES',
            'Maximum files per upload exceeded'
        );
    }

    const validated = [];

    let totalBytes = 0;

    for (const file of files) {

        const result = validateAttachmentFile(file);

        totalBytes += result.sizeBytes;

        if (
            totalBytes >
            ATTACHMENT_LIMITS.maxBatchBytes
        ) {

            throw attachmentError(
                'BATCH_TOO_LARGE',
                'Combined attachment size exceeds the limit'
            );
        }

        validated.push(result);
    }

    return {
        files: validated,
        totalBytes
    };
}
