import assert from 'node:assert/strict';

import { randomUUID } from 'node:crypto';

import {
    ATTACHMENT_LIMITS,
    ALLOWED_ATTACHMENT_TYPES
} from '../src/config/attachment.config.js';

import {
    validateAttachmentFilename,
    validateAttachmentFile,
    validateAttachmentBatch,
    attachmentUploadSchema,
    attachmentIdSchema
} from '../src/validators/attachment.validator.js';


let passed = 0;


function pass(message) {

    passed++;

    console.log(`PASS ${passed}: ${message}`);
}


function reject(label, operation, code) {

    assert.throws(
        operation,
        error => error.code === code,
        label
    );

    pass(label);
}


function textFile(
    name = 'report.txt',
    buffer = Buffer.from('NiteOps attachment test')
) {

    return {
        originalname: name,
        mimetype: 'text/plain',
        buffer
    };
}


try {

    console.log('\n===== CONFIGURATION =====');

    assert.equal(
        ATTACHMENT_LIMITS.maxFileBytes,
        10 * 1024 * 1024
    );

    pass('Individual file limit correct');

    assert.equal(
        ATTACHMENT_LIMITS.maxBatchBytes,
        25 * 1024 * 1024
    );

    pass('Combined batch limit correct');

    assert.equal(
        ATTACHMENT_LIMITS.maxFilesPerUpload,
        5
    );

    pass('Maximum upload count correct');

    assert.equal(
        ATTACHMENT_LIMITS.maxAttachmentsPerTicket,
        20
    );

    pass('Ticket attachment limit configured');

    assert.ok(Object.isFrozen(ATTACHMENT_LIMITS));

    pass('Attachment configuration immutable');

    assert.ok(Object.isFrozen(ALLOWED_ATTACHMENT_TYPES));

    pass('Allowed MIME configuration immutable');


    console.log('\n===== FILENAME VALIDATION =====');

    for (const filename of [

        'report.txt',
        'server.log',
        'error report.txt',
        'SCREENSHOT.PNG',
        'document.pdf',
        'report.csv',
        'image.jpeg',
        'image.webp',
        'image.jpg',
        'தமிழ்.txt'

    ]) {

        const result =
            validateAttachmentFilename(filename);

        assert.equal(
            result.filename,
            filename.normalize('NFC')
        );

        pass(`Valid filename: ${filename}`);
    }


    for (const filename of [

        '',
        null,
        123,
        '../report.txt',
        '..\\report.txt',
        '/report.txt',
        'C:\\report.txt',
        'folder/report.txt',
        'folder\\report.txt',
        'report.txt:stream',
        'report?.txt',
        'report*.txt',
        'report|.txt',
        'report".txt',
        'report<.txt',
        'report>.txt',
        'CON.txt',
        'PRN.txt',
        'AUX.txt',
        'NUL.txt',
        'COM1.txt',
        'LPT9.txt',
        'COM1.backup.txt',
        'report\u0000.txt',
        'report\n.txt',
        'report\u202E.txt',
        'report\u2066.txt',
        '.hidden.txt',
        ' report.txt',
        'report.txt ',
        'report..txt',
        'report.txt.'

    ]) {

        reject(
            `Unsafe filename rejected: ${JSON.stringify(filename)}`,
            () => validateAttachmentFilename(filename),
            'INVALID_FILENAME'
        );
    }


    const maximumFilename =
        'a'.repeat(251) + '.txt';

    assert.equal(
        Buffer.byteLength(maximumFilename),
        255
    );

    validateAttachmentFilename(maximumFilename);

    pass('Exact filename byte limit accepted');


    reject(
        'Filename exceeding byte limit rejected',
        () => validateAttachmentFilename(
            'a'.repeat(252) + '.txt'
        ),
        'INVALID_FILENAME'
    );


    reject(
        'Multibyte filename limit enforced',
        () => validateAttachmentFilename(
            'é'.repeat(126) + '.txt'
        ),
        'INVALID_FILENAME'
    );


    console.log('\n===== UNSUPPORTED FILE TYPES =====');

    for (const filename of [

        'program.exe',
        'program.dll',
        'script.bat',
        'script.cmd',
        'script.ps1',
        'script.js',
        'script.vbs',
        'script.sh',
        'page.html',
        'image.svg',
        'archive.zip',
        'archive.rar',
        'archive.7z',
        'document.docx',
        'spreadsheet.xlsx',
        'document.docm',
        'spreadsheet.xlsm',
        'report',
        'report.pdf.exe'

    ]) {

        reject(
            `Unsupported file rejected: ${filename}`,
            () => validateAttachmentFilename(filename),
            'FILE_TYPE_NOT_ALLOWED'
        );
    }


    console.log('\n===== FILE CONTENT VALIDATION =====');

    const png = Buffer.from(
        'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aWZkAAAAASUVORK5CYII=',
        'base64'
    );

    const pngResult = validateAttachmentFile({

        originalname: 'pixel.png',

        mimetype: 'image/png',

        buffer: png
    });

    assert.equal(pngResult.sizeBytes, png.length);

    pass('PNG signature fixture accepted');


    const jpeg = Buffer.from([
        0xFF, 0xD8, 0xFF, 0xD9
    ]);

    for (const extension of ['jpg', 'jpeg']) {

        validateAttachmentFile({

            originalname: `image.${extension}`,

            mimetype: 'image/jpeg',

            buffer: jpeg
        });

        pass(`JPEG signature fixture accepted: ${extension}`);
    }


    const webp = Buffer.alloc(20);

    webp.write('RIFF', 0);

    webp.writeUInt32LE(12, 4);

    webp.write('WEBP', 8);

    webp.write('VP8 ', 12);

    webp.writeUInt32LE(0, 16);

    validateAttachmentFile({

        originalname: 'image.webp',

        mimetype: 'image/webp',

        buffer: webp
    });

    pass('WEBP signature fixture accepted');


    const pdf = Buffer.from(
        '%PDF-1.4\n%%EOF\n'
    );

    validateAttachmentFile({

        originalname: 'document.pdf',

        mimetype: 'application/pdf',

        buffer: pdf
    });

    pass('PDF signature fixture accepted');


    validateAttachmentFile(textFile());

    pass('Valid text file accepted');


    validateAttachmentFile(
        textFile('server.log')
    );

    pass('Valid log file accepted');


    validateAttachmentFile({

        originalname: 'report.csv',

        mimetype: 'text/csv',

        buffer: Buffer.from('name,status\nserver,active')
    });

    pass('Valid CSV accepted');


    validateAttachmentFile(
        textFile(
            'unicode.txt',
            Buffer.from('NiteOps — தமிழ்')
        )
    );

    pass('Valid Unicode text accepted');


    for (const [filename, mimetype] of [

        ['fake.png', 'image/png'],
        ['fake.jpg', 'image/jpeg'],
        ['fake.jpeg', 'image/jpeg'],
        ['fake.webp', 'image/webp'],
        ['fake.pdf', 'application/pdf']

    ]) {

        reject(
            `Fake content rejected: ${filename}`,
            () => validateAttachmentFile({

                originalname: filename,

                mimetype,

                buffer: Buffer.from('Invalid content')
            }),
            'INVALID_FILE_CONTENT'
        );
    }


    reject(
        'JPEG missing end marker rejected',
        () => validateAttachmentFile({

            originalname: 'broken.jpg',

            mimetype: 'image/jpeg',

            buffer: Buffer.from([
                0xFF, 0xD8, 0xFF, 0x00
            ])
        }),
        'INVALID_FILE_CONTENT'
    );


    reject(
        'PDF missing EOF marker rejected',
        () => validateAttachmentFile({

            originalname: 'broken.pdf',

            mimetype: 'application/pdf',

            buffer: Buffer.from('%PDF-1.4\n')
        }),
        'INVALID_FILE_CONTENT'
    );


    const brokenWebp = Buffer.from(webp);

    brokenWebp.writeUInt32LE(999, 4);

    reject(
        'WEBP invalid container length rejected',
        () => validateAttachmentFile({

            originalname: 'broken.webp',

            mimetype: 'image/webp',

            buffer: brokenWebp
        }),
        'INVALID_FILE_CONTENT'
    );


    for (const buffer of [

        Buffer.from([0x00]),
        Buffer.from([0xFF, 0xFE]),
        Buffer.from([0xC0, 0xAF]),
        Buffer.from([0x01, 0x02])

    ]) {

        reject(
            'Invalid binary or UTF-8 text rejected',
            () => validateAttachmentFile(
                textFile('report.txt', buffer)
            ),
            'INVALID_FILE_CONTENT'
        );
    }


    reject(
        'MIME mismatch rejected',
        () => validateAttachmentFile({

            ...textFile(),

            mimetype: 'image/png'
        }),
        'MIME_TYPE_MISMATCH'
    );


    reject(
        'Missing MIME type rejected',
        () => validateAttachmentFile({

            ...textFile(),

            mimetype: undefined
        }),
        'MIME_TYPE_MISMATCH'
    );


    validateAttachmentFile({

        ...textFile(),

        mimetype: 'TEXT/PLAIN'
    });

    pass('MIME type case normalized');


    for (const file of [

        null,
        undefined,
        {},
        'invalid',
        { buffer: 'invalid' }

    ]) {

        reject(
            'Invalid file object rejected',
            () => validateAttachmentFile(file),
            'INVALID_FILE'
        );
    }


    console.log('\n===== SIZE AND BATCH LIMITS =====');

    reject(
        'Empty file rejected',
        () => validateAttachmentFile(
            textFile('empty.txt', Buffer.alloc(0))
        ),
        'EMPTY_FILE'
    );


    const maxBuffer = Buffer.alloc(
        ATTACHMENT_LIMITS.maxFileBytes,
        65
    );

    assert.equal(
        validateAttachmentFile(
            textFile('maximum.txt', maxBuffer)
        ).sizeBytes,
        ATTACHMENT_LIMITS.maxFileBytes
    );

    pass('Exact individual size limit accepted');


    reject(
        'Individual limit plus one byte rejected',
        () => validateAttachmentFile(
            textFile(
                'large.txt',
                Buffer.alloc(
                    ATTACHMENT_LIMITS.maxFileBytes + 1,
                    65
                )
            )
        ),
        'FILE_TOO_LARGE'
    );


    const fiveFiles = Array.from(

        { length: 5 },

        (_, index) => textFile(`file-${index}.txt`)
    );

    assert.equal(
        validateAttachmentBatch(fiveFiles).files.length,
        5
    );

    pass('Exact maximum file count accepted');


    reject(
        'Six-file upload rejected',
        () => validateAttachmentBatch([
            ...fiveFiles,
            textFile('extra.txt')
        ]),
        'TOO_MANY_FILES'
    );


    for (const batch of [null, undefined, {}, []]) {

        reject(
            'Invalid attachment batch rejected',
            () => validateAttachmentBatch(batch),
            'INVALID_FILE_BATCH'
        );
    }


    const fiveMiB = Buffer.alloc(
        5 * 1024 * 1024,
        65
    );

    const maximumBatch = [

        textFile('first.txt', maxBuffer),

        textFile('second.txt', maxBuffer),

        textFile('third.txt', fiveMiB)
    ];

    assert.equal(
        validateAttachmentBatch(maximumBatch).totalBytes,
        ATTACHMENT_LIMITS.maxBatchBytes
    );

    pass('Exact combined size limit accepted');


    reject(
        'Combined limit plus one byte rejected',
        () => validateAttachmentBatch([
            ...maximumBatch,
            textFile('extra.txt', Buffer.from('A'))
        ]),
        'BATCH_TOO_LARGE'
    );


    reject(
        'Invalid file inside valid batch rejected',
        () => validateAttachmentBatch([

            textFile(),

            {
                ...textFile(),
                buffer: Buffer.alloc(0)
            }
        ]),
        'EMPTY_FILE'
    );


    console.log('\n===== METADATA VALIDATION =====');

    const uuid = randomUUID();

    assert.equal(
        attachmentIdSchema.parse({ id: uuid }).id,
        uuid
    );

    pass('Valid attachment UUID accepted');


    assert.equal(
        attachmentIdSchema.safeParse({
            id: 'invalid'
        }).success,
        false
    );

    pass('Invalid attachment UUID rejected');


    assert.equal(
        attachmentUploadSchema.parse({}).visibility,
        'public'
    );

    pass('Default public visibility correct');


    assert.equal(
        attachmentUploadSchema.parse({
            visibility: 'internal'
        }).visibility,
        'internal'
    );

    pass('Internal visibility metadata accepted');


    assert.equal(
        attachmentUploadSchema.parse({
            messageId: uuid
        }).messageId,
        uuid
    );

    pass('Valid message UUID accepted');


    assert.equal(
        attachmentUploadSchema.parse({
            messageId: null
        }).messageId,
        null
    );

    pass('Unlinked attachment metadata accepted');


    for (const input of [

        { visibility: 'private' },

        { visibility: 'PUBLIC' },

        { visibility: null },

        { messageId: 'invalid' },

        { organizationId: uuid },

        { ticketId: uuid },

        { uploadedBy: uuid },

        { storageKey: 'injected' },

        { sizeBytes: 1 },

        { mimeType: 'image/png' },

        { role: 'super_admin' },

        { originalFilename: 'injected.txt' }

    ]) {

        assert.equal(
            attachmentUploadSchema.safeParse(input).success,
            false
        );

        pass(
            `Invalid metadata rejected: ${JSON.stringify(input)}`
        );
    }


    console.log('\n====================================');

    console.log(
        `ATTACHMENT VALIDATION: ${passed} PASSED`
    );

    console.log('====================================');

} catch (error) {

    console.error('TEST FAILED:', error.message);

    console.error(error.stack);

    process.exitCode = 1;
}
