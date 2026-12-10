import 'dotenv/config';
import { createS3Storage } from './s3-storage.service.js';

import path from 'node:path';

import {
    mkdir,
    lstat,
    realpath,
    open,
    unlink
} from 'node:fs/promises';

import { constants } from 'node:fs';

import {
    randomUUID,
    createHash
} from 'node:crypto';

import { fileURLToPath } from 'node:url';

import {
    ATTACHMENT_LIMITS
} from '../config/attachment.config.js';


const defaultRoot = fileURLToPath(
    new URL('../../uploads/attachments/', import.meta.url)
);


const STORAGE_KEY_PATTERN =
    /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;


function storageError(code, message) {

    const error = new Error(message);

    error.code = code;

    return error;
}


export function validateStorageKey(key) {

    if (
        typeof key !== 'string' ||
        !STORAGE_KEY_PATTERN.test(key)
    ) {

        throw storageError(
            'INVALID_STORAGE_KEY',
            'Invalid attachment storage key'
        );
    }

    return key;
}


export function calculateFileChecksum(buffer) {

    if (!Buffer.isBuffer(buffer)) {

        throw storageError(
            'INVALID_STORAGE_BUFFER',
            'File buffer is required'
        );
    }

    return createHash('sha256')
        .update(buffer)
        .digest('hex');
}


export function createLocalStorage(root = defaultRoot) {

    if (
        typeof root !== 'string' ||
        !path.isAbsolute(root)
    ) {

        throw storageError(
            'INVALID_STORAGE_ROOT',
            'An absolute storage directory is required'
        );
    }

    const storageRoot = path.resolve(root);


    async function initialize() {

        await mkdir(storageRoot, {
            recursive: true,
            mode: 0o700
        });

        const info = await lstat(storageRoot);

        if (
            info.isSymbolicLink() ||
            !info.isDirectory()
        ) {

            throw storageError(
                'UNSAFE_STORAGE_ROOT',
                'Storage directory is unsafe'
            );
        }

        const resolved = await realpath(storageRoot);

        const normalize = value =>
            process.platform === 'win32'
                ? value.toLowerCase()
                : value;

        if (
            normalize(path.resolve(resolved)) !==
            normalize(storageRoot)
        ) {

            throw storageError(
                'UNSAFE_STORAGE_ROOT',
                'Redirected storage directory is not allowed'
            );
        }
    }


    function resolveKey(key) {

        validateStorageKey(key);

        const target = path.resolve(
            storageRoot,
            key
        );

        if (
            path.dirname(target) !== storageRoot
        ) {

            throw storageError(
                'INVALID_STORAGE_PATH',
                'Storage path is outside its directory'
            );
        }

        return target;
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

        await initialize();

        const content = Buffer.from(buffer);

        const checksum =
            calculateFileChecksum(content);

        const storageKey = validateStorageKey(reservedKey);

        const target = resolveKey(storageKey);

        let handle;

        let created = false;

        try {

            handle = await open(
                target,
                'wx',
                0o600
            );

            created = true;

            await handle.writeFile(content);

            await handle.sync();

            await handle.close();

            handle = null;

            return {

                storageKey,

                sizeBytes: content.length,

                checksum
            };

        } catch (error) {

            if (handle) {

                await handle.close().catch(() => {});
            }

            if (created) {

                try {

                    await unlink(target);

                } catch (cleanupError) {

                    if (cleanupError.code !== 'ENOENT') {

                        throw new AggregateError(
                            [error, cleanupError],
                            'Storage write and cleanup failed'
                        );
                    }
                }
            }

            throw error;
        }
    }


    async function read(key, expected = {}) {

        const target = resolveKey(key);

        await initialize();

        let handle;

        try {

            const info = await lstat(target);

            if (
                info.isSymbolicLink() ||
                !info.isFile() ||
                info.nlink !== 1
            ) {

                throw storageError(
                    'UNSAFE_STORAGE_FILE',
                    'Unsafe attachment storage file'
                );
            }

            handle = await open(
                target,
                constants.O_RDONLY |
                (constants.O_NOFOLLOW || 0)
            );

            const openedInfo = await handle.stat();

            if (
                !openedInfo.isFile() ||
                openedInfo.nlink !== 1 ||
                openedInfo.dev !== info.dev ||
                openedInfo.ino !== info.ino
            ) {

                throw storageError(
                    'UNSAFE_STORAGE_FILE',
                    'Storage file changed during access'
                );
            }

            if (
                openedInfo.size === 0 ||
                openedInfo.size >
                    ATTACHMENT_LIMITS.maxFileBytes
            ) {

                throw storageError(
                    'STORAGE_INTEGRITY_FAILED',
                    'Stored file size is invalid'
                );
            }

            const buffer = Buffer.alloc(
                openedInfo.size + 1
            );

            let offset = 0;

            while (offset < buffer.length) {

                const result = await handle.read(
                    buffer,
                    offset,
                    buffer.length - offset,
                    offset
                );

                if (result.bytesRead === 0) {
                    break;
                }

                offset += result.bytesRead;
            }

            if (offset !== openedInfo.size) {

                throw storageError(
                    'STORAGE_INTEGRITY_FAILED',
                    'Stored file size changed during read'
                );
            }

            const content = buffer.subarray(0, offset);

            if (
                expected.sizeBytes !== undefined &&
                Number(expected.sizeBytes) !== content.length
            ) {

                throw storageError(
                    'STORAGE_INTEGRITY_FAILED',
                    'Stored file size does not match metadata'
                );
            }

            const checksum =
                calculateFileChecksum(content);

            if (
                expected.checksum !== undefined &&
                expected.checksum !== checksum
            ) {

                throw storageError(
                    'STORAGE_INTEGRITY_FAILED',
                    'Stored file checksum does not match metadata'
                );
            }

            return {

                buffer: content,

                sizeBytes: content.length,

                checksum
            };

        } catch (error) {

            if (error.code === 'ENOENT') {

                throw storageError(
                    'STORAGE_FILE_NOT_FOUND',
                    'Stored attachment was not found'
                );
            }

            throw error;

        } finally {

            if (handle) {

                await handle.close();
            }
        }
    }


    async function remove(key) {

        const target = resolveKey(key);

        await initialize();

        try {

            const info = await lstat(target);

            if (
                info.isSymbolicLink() ||
                !info.isFile() ||
                info.nlink !== 1
            ) {

                throw storageError(
                    'UNSAFE_STORAGE_FILE',
                    'Unsafe attachment storage file'
                );
            }

            await unlink(target);

            return { removed: true };

        } catch (error) {

            if (error.code === 'ENOENT') {

                return { removed: false };
            }

            throw error;
        }
    }


    return Object.freeze({

        initialize,

        save,

        read,

        remove
    });
}



export function createAttachmentStorage() {
    const driver =
        process.env.ATTACHMENT_STORAGE_DRIVER ||
        (
            process.env.NODE_ENV === 'production'
                ? 's3'
                : 'local'
        );

    if (driver === 'local') {
        if (process.env.NODE_ENV === 'production') {
            throw storageError(
                'UNSAFE_STORAGE_CONFIGURATION',
                'Local attachment storage is disabled in production'
            );
        }

        return createLocalStorage(process.env.ATTACHMENT_LOCAL_ROOT || defaultRoot);
    }

    if (driver === 's3') {
        return createS3Storage({
            bucket: process.env.ATTACHMENT_S3_BUCKET,
            region: process.env.ATTACHMENT_S3_REGION,
            endpoint: process.env.ATTACHMENT_S3_ENDPOINT,
            forcePathStyle:
                process.env.ATTACHMENT_S3_FORCE_PATH_STYLE === 'true'
        });
    }

    throw storageError(
        'INVALID_STORAGE_DRIVER',
        'Unsupported attachment storage driver'
    );
}

export const attachmentStorage =
    createAttachmentStorage();
