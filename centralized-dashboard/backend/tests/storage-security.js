import assert from 'node:assert/strict';
import path from 'node:path';
import os from 'node:os';

import {
    mkdtemp,
    mkdir,
    rm,
    readdir,
    writeFile,
    readFile,
    realpath,
    symlink,
    link
} from 'node:fs/promises';

import {
    randomUUID,
    createHash
} from 'node:crypto';

import {
    createLocalStorage,
    validateStorageKey,
    calculateFileChecksum
} from '../src/services/storage.service.js';

import {
    ATTACHMENT_LIMITS
} from '../src/config/attachment.config.js';


let passed = 0;
let skipped = 0;
let sandbox;


function pass(message) {

    passed++;

    console.log(`PASS ${passed}: ${message}`);
}


async function reject(label, operation, code) {

    await assert.rejects(
        operation,
        error => error.code === code,
        label
    );

    pass(label);
}


function rejectSync(label, operation, code) {

    assert.throws(
        operation,
        error => error.code === code,
        label
    );

    pass(label);
}


try {

    sandbox = await mkdtemp(
        path.join(
            await realpath(os.tmpdir()),
            'niteops-storage-security-'
        )
    );

    const root = path.join(sandbox, 'private');

    const storage = createLocalStorage(root);

    const content = Buffer.from(
        'NiteOps secure attachment test'
    );


    console.log('\n===== INITIALIZATION =====');

    await storage.initialize();

    pass('Storage directory initialized');

    await storage.initialize();

    pass('Repeated initialization safe');

    assert.ok(Object.isFrozen(storage));

    pass('Storage interface immutable');


    for (const value of [
        null,
        123,
        '',
        'relative/uploads'
    ]) {

        rejectSync(
            'Invalid storage root rejected',
            () => createLocalStorage(value),
            'INVALID_STORAGE_ROOT'
        );
    }


    console.log('\n===== STORAGE KEY SECURITY =====');

    const validKey = randomUUID();

    assert.equal(
        validateStorageKey(validKey),
        validKey
    );

    pass('Valid UUID storage key accepted');


    for (const key of [
        null,
        undefined,
        123,
        '',
        '../secret.txt',
        '..\\secret.txt',
        '/secret.txt',
        'C:\\secret.txt',
        'file.txt',
        validKey.toUpperCase(),
        validKey + '.txt',
        validKey + '/extra',
        validKey + '\\extra',
        validKey + ':stream',
        validKey + '\u0000',
        '00000000-0000-0000-0000-000000000000'
    ]) {

        rejectSync(
            'Invalid storage key rejected',
            () => validateStorageKey(key),
            'INVALID_STORAGE_KEY'
        );
    }


    await reject(
        'Read traversal rejected',
        () => storage.read('../secret.txt'),
        'INVALID_STORAGE_KEY'
    );

    await reject(
        'Removal traversal rejected',
        () => storage.remove('../secret.txt'),
        'INVALID_STORAGE_KEY'
    );


    console.log('\n===== CHECKSUM VERIFICATION =====');

    const expectedChecksum = createHash('sha256')
        .update(content)
        .digest('hex');

    assert.equal(
        calculateFileChecksum(content),
        expectedChecksum
    );

    pass('SHA-256 matches independent calculation');

    assert.equal(
        calculateFileChecksum(Buffer.from('abc')),
        'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad'
    );

    pass('Known SHA-256 test vector verified');

    rejectSync(
        'Invalid checksum input rejected',
        () => calculateFileChecksum('invalid'),
        'INVALID_STORAGE_BUFFER'
    );


    console.log('\n===== FILE STORAGE =====');

    const saved = await storage.save(content);

    assert.equal(
        saved.sizeBytes,
        content.length
    );

    pass('Saved file size correct');

    assert.equal(
        saved.checksum,
        expectedChecksum
    );

    pass('Saved file checksum correct');

    assert.deepEqual(
        await readFile(
            path.join(root, saved.storageKey)
        ),
        content
    );

    pass('Physical file content correct');

    assert.deepEqual(
        (await storage.read(saved.storageKey, saved)).buffer,
        content
    );

    pass('Stored file retrieved successfully');

    const duplicate = await storage.save(content);

    assert.notEqual(
        saved.storageKey,
        duplicate.storageKey
    );

    pass('Duplicate content receives unique key');

    assert.equal(
        (await readdir(root)).length,
        2
    );

    pass('Existing files not overwritten');


    console.log('\n===== FILE SIZE BOUNDARIES =====');

    for (const buffer of [
        null,
        undefined,
        'invalid',
        Buffer.alloc(0)
    ]) {

        await reject(
            'Invalid storage buffer rejected',
            () => storage.save(buffer),
            'INVALID_STORAGE_BUFFER'
        );
    }


    const maximum = Buffer.alloc(
        ATTACHMENT_LIMITS.maxFileBytes,
        65
    );

    const maxFile = await storage.save(maximum);

    assert.equal(
        maxFile.sizeBytes,
        ATTACHMENT_LIMITS.maxFileBytes
    );

    pass('Exact maximum file size accepted');

    assert.deepEqual(
        (await storage.read(
            maxFile.storageKey,
            maxFile
        )).buffer,
        maximum
    );

    pass('Maximum-sized file retrieved correctly');

    await storage.remove(maxFile.storageKey);


    await reject(
        'Maximum size plus one byte rejected',
        () => storage.save(
            Buffer.alloc(
                ATTACHMENT_LIMITS.maxFileBytes + 1
            )
        ),
        'FILE_TOO_LARGE'
    );


    console.log('\n===== INTEGRITY AND TAMPERING =====');

    await reject(
        'Incorrect expected size rejected',
        () => storage.read(
            saved.storageKey,
            { sizeBytes: 1 }
        ),
        'STORAGE_INTEGRITY_FAILED'
    );

    await reject(
        'Incorrect expected checksum rejected',
        () => storage.read(
            saved.storageKey,
            { checksum: '0'.repeat(64) }
        ),
        'STORAGE_INTEGRITY_FAILED'
    );


    const target = path.join(
        root,
        saved.storageKey
    );

    await writeFile(
        target,
        Buffer.alloc(content.length, 66)
    );

    await reject(
        'Same-size content tampering detected',
        () => storage.read(saved.storageKey, saved),
        'STORAGE_INTEGRITY_FAILED'
    );


    await writeFile(
        target,
        Buffer.from('short')
    );

    await reject(
        'Truncated file detected',
        () => storage.read(saved.storageKey, saved),
        'STORAGE_INTEGRITY_FAILED'
    );


    await writeFile(
        target,
        Buffer.alloc(0)
    );

    await reject(
        'Empty stored file rejected',
        () => storage.read(saved.storageKey),
        'STORAGE_INTEGRITY_FAILED'
    );


    await writeFile(
        target,
        Buffer.alloc(
            ATTACHMENT_LIMITS.maxFileBytes + 1
        )
    );

    await reject(
        'Oversized stored file rejected',
        () => storage.read(saved.storageKey),
        'STORAGE_INTEGRITY_FAILED'
    );


    await writeFile(target, content);

    assert.deepEqual(
        (await storage.read(saved.storageKey, saved)).buffer,
        content
    );

    pass('Restored file passes integrity verification');


    console.log('\n===== FILESYSTEM ISOLATION =====');

    const outsideFile = path.join(
        sandbox,
        'outside.txt'
    );

    await writeFile(
        outsideFile,
        'Protected test content'
    );

    const directoryKey = randomUUID();

    await mkdir(
        path.join(root, directoryKey)
    );

    await reject(
        'Directory cannot be read as attachment',
        () => storage.read(directoryKey),
        'UNSAFE_STORAGE_FILE'
    );

    await reject(
        'Directory cannot be removed as attachment',
        () => storage.remove(directoryKey),
        'UNSAFE_STORAGE_FILE'
    );

    await rm(
        path.join(root, directoryKey),
        { recursive: true }
    );


    const hardLinkKey = randomUUID();

    const hardLinkPath = path.join(
        root,
        hardLinkKey
    );

    await link(outsideFile, hardLinkPath);

    await reject(
        'Hard-linked file read rejected',
        () => storage.read(hardLinkKey),
        'UNSAFE_STORAGE_FILE'
    );

    await reject(
        'Hard-linked file removal rejected',
        () => storage.remove(hardLinkKey),
        'UNSAFE_STORAGE_FILE'
    );

    await rm(hardLinkPath);


    const symlinkKey = randomUUID();

    const symlinkPath = path.join(
        root,
        symlinkKey
    );

    let symlinkCreated = false;

    try {

        await symlink(
            outsideFile,
            symlinkPath,
            'file'
        );

        symlinkCreated = true;

    } catch (error) {

        if (
            !['EPERM', 'EACCES', 'ENOSYS', 'ENOTSUP']
                .includes(error.code)
        ) {
            throw error;
        }

        skipped += 2;

        console.log(
            'SKIP: File symlink tests unavailable on this system'
        );
    }


    if (symlinkCreated) {

        await reject(
            'Symbolic-link read rejected',
            () => storage.read(symlinkKey),
            'UNSAFE_STORAGE_FILE'
        );

        await reject(
            'Symbolic-link removal rejected',
            () => storage.remove(symlinkKey),
            'UNSAFE_STORAGE_FILE'
        );

        await rm(symlinkPath);
    }


    const redirectedRoot = path.join(
        sandbox,
        'redirected'
    );

    await symlink(
        root,
        redirectedRoot,
        process.platform === 'win32'
            ? 'junction'
            : 'dir'
    );

    await reject(
        'Redirected storage root rejected',
        () => createLocalStorage(
            redirectedRoot
        ).initialize(),
        'UNSAFE_STORAGE_ROOT'
    );

    await rm(redirectedRoot);


    assert.equal(
        await readFile(outsideFile, 'utf8'),
        'Protected test content'
    );

    pass('External file remains unchanged');


    console.log('\n===== REMOVAL AND MISSING FILES =====');

    assert.equal(
        (await storage.remove(saved.storageKey)).removed,
        true
    );

    pass('Attachment removal successful');

    assert.equal(
        (await storage.remove(saved.storageKey)).removed,
        false
    );

    pass('Repeated removal handled safely');

    await reject(
        'Removed file cannot be retrieved',
        () => storage.read(saved.storageKey),
        'STORAGE_FILE_NOT_FOUND'
    );

    await reject(
        'Unknown storage key handled',
        () => storage.read(randomUUID()),
        'STORAGE_FILE_NOT_FOUND'
    );

    await storage.remove(duplicate.storageKey);

    assert.equal(
        (await readdir(root)).length,
        0
    );

    pass('Storage empty after cleanup');


    console.log('\n===== CONCURRENT OPERATIONS =====');

    const start = performance.now();

    const files = await Promise.all(
        Array.from(
            { length: 50 },
            () => storage.save(content)
        )
    );

    assert.equal(
        files.length,
        50
    );

    pass('50 concurrent writes completed');

    assert.equal(
        new Set(
            files.map(file => file.storageKey)
        ).size,
        50
    );

    pass('All concurrent storage keys unique');

    assert.equal(
        (await readdir(root)).length,
        50
    );

    pass('All concurrent files physically present');

    const results = await Promise.all(
        files.map(
            file => storage.read(
                file.storageKey,
                file
            )
        )
    );

    assert.ok(
        results.every(
            result => result.buffer.equals(content)
        )
    );

    pass('All concurrent reads verified');

    assert.ok(
        results.every(
            result => result.checksum === expectedChecksum
        )
    );

    pass('All concurrent checksums correct');


    const removed = await Promise.all(
        files.map(
            file => storage.remove(file.storageKey)
        )
    );

    assert.ok(
        removed.every(
            result => result.removed
        )
    );

    pass('All concurrent files removed');

    assert.equal(
        (await readdir(root)).length,
        0
    );

    pass('No residual concurrent files');

    console.log(
        `Concurrent operation duration: ${
            (performance.now() - start).toFixed(2)
        } ms`
    );


    console.log('\n====================================');
    console.log(`STORAGE SECURITY: ${passed} PASSED`);
    console.log(`SKIPPED: ${skipped}`);
    console.log('====================================');

} catch (error) {

    console.error('TEST FAILED:', error.message);
    console.error(error.stack);

    process.exitCode = 1;

} finally {

    if (sandbox) {

        await rm(sandbox, {
            recursive: true,
            force: true
        });

        console.log('Temporary test storage cleaned.');
    }
}
