import {
    S3Client,
    HeadBucketCommand,
    PutObjectCommand,
    GetObjectCommand,
    DeleteObjectCommand
} from '@aws-sdk/client-s3';

import { NodeHttpHandler } from '@smithy/node-http-handler';
import { addAbortSignal } from 'node:stream';

import {
    randomUUID,
    createHash
} from 'node:crypto';

import {
    ATTACHMENT_LIMITS
} from '../config/attachment.config.js';

function storageError(code, message) {
    const error = new Error(message);
    error.code = code;
    return error;
}

function validateKey(key) {
    if (
        typeof key !== 'string' ||
        !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(key)
    ) {
        throw storageError(
            'INVALID_STORAGE_KEY',
            'Invalid attachment storage key'
        );
    }

    return key;
}

function checksum(buffer) {
    return createHash('sha256')
        .update(buffer)
        .digest('hex');
}

export function createS3Storage(options = {}) {
    const bucket = options.bucket;
    const region = options.region;
    const endpoint = options.endpoint || undefined;

    if (!bucket || !region) {
        throw storageError(
            'INVALID_STORAGE_CONFIGURATION',
            'Storage bucket and region are required'
        );
    }

    if (endpoint) {
        const url = new URL(endpoint);

        if (
            url.protocol !== 'https:' &&
            process.env.NODE_ENV === 'production'
        ) {
            throw storageError(
                'UNSAFE_STORAGE_ENDPOINT',
                'Production storage requires HTTPS'
            );
        }
    }

    const client = options.client || new S3Client({
        region,
        endpoint,
        forcePathStyle: options.forcePathStyle === true,
        maxAttempts: 2,
        requestHandler: new NodeHttpHandler({
            connectionTimeout: 3000,
            requestTimeout: 15000
        })
    });

    function objectKey(key) {
        return `attachments/${validateKey(key)}`;
    }

    async function initialize() {
        await client.send(
            new HeadBucketCommand({
                Bucket: bucket
            }),
            {
                abortSignal: AbortSignal.timeout(20000)
            }
        );
    }

    async function save(buffer, reservedKey = randomUUID()) {
        if (
            !Buffer.isBuffer(buffer) ||
            buffer.length === 0
        ) {
            throw storageError(
                'INVALID_STORAGE_BUFFER',
                'A non-empty file buffer is required'
            );
        }

        if (
            buffer.length >
            ATTACHMENT_LIMITS.maxFileBytes
        ) {
            throw storageError(
                'FILE_TOO_LARGE',
                'Storage file size limit exceeded'
            );
        }

        const content = Buffer.from(buffer);
        const storageKey = validateKey(reservedKey);
        const digest = checksum(content);

        await client.send(
            new PutObjectCommand({
                Bucket: bucket,
                Key: objectKey(storageKey),
                Body: content,
                ContentLength: content.length,
                ContentType: 'application/octet-stream',
                IfNoneMatch: '*',
                ChecksumSHA256: Buffer
                    .from(digest, 'hex')
                    .toString('base64')
            }),
            {
                abortSignal: AbortSignal.timeout(20000)
            }
        );

        return {
            storageKey,
            sizeBytes: content.length,
            checksum: digest
        };
    }

    async function read(key, expected = {}) {
        const target = objectKey(key);
        const signal = AbortSignal.timeout(20000);

        let body;

        try {
            const result = await client.send(
                new GetObjectCommand({
                    Bucket: bucket,
                    Key: target
                }),
                { abortSignal: signal }
            );

            body = result.Body;

            const declaredSize = Number(
                result.ContentLength
            );

            if (
                !body ||
                !Number.isSafeInteger(declaredSize) ||
                declaredSize < 1 ||
                declaredSize >
                    ATTACHMENT_LIMITS.maxFileBytes ||
                (
                    expected.sizeBytes !== undefined &&
                    declaredSize !== Number(expected.sizeBytes)
                )
            ) {
                throw storageError(
                    'STORAGE_INTEGRITY_FAILED',
                    'Stored file size is invalid'
                );
            }

            // S3_ACTIVE_DOWNLOAD_TIMEOUT_V1
            addAbortSignal(signal, body);
            signal.throwIfAborted();

            const chunks = [];
            let size = 0;

            for await (const chunk of body) {
                signal.throwIfAborted();

                const content = Buffer.from(chunk);
                size += content.length;

                if (
                    size > declaredSize ||
                    size > ATTACHMENT_LIMITS.maxFileBytes
                ) {
                    throw storageError(
                        'STORAGE_INTEGRITY_FAILED',
                        'Stored file exceeds its size limit'
                    );
                }

                chunks.push(content);
            }

            signal.throwIfAborted();

            if (size !== declaredSize) {
                throw storageError(
                    'STORAGE_INTEGRITY_FAILED',
                    'Stored file size does not match metadata'
                );
            }

            const buffer = Buffer.concat(chunks, size);
            const digest = checksum(buffer);

            if (
                expected.checksum !== undefined &&
                digest !== expected.checksum
            ) {
                throw storageError(
                    'STORAGE_INTEGRITY_FAILED',
                    'Stored file checksum does not match metadata'
                );
            }

            return {
                buffer,
                sizeBytes: size,
                checksum: digest
            };

        } catch (error) {
            if (
                error.name === 'NoSuchKey' ||
                error.$metadata?.httpStatusCode === 404
            ) {
                throw storageError(
                    'STORAGE_FILE_NOT_FOUND',
                    'Stored attachment was not found'
                );
            }

            throw error;

        } finally {
            body?.destroy?.();
        }
    }

    async function remove(key) {
        await client.send(
            new DeleteObjectCommand({
                Bucket: bucket,
                Key: objectKey(key)
            }),
            {
                abortSignal: AbortSignal.timeout(20000)
            }
        );

        return { removed: true };
    }

    return Object.freeze({
        initialize,
        save,
        read,
        remove
    });
}
