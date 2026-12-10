const MiB = 1024 * 1024;

export const ATTACHMENT_LIMITS = Object.freeze({

    maxFileBytes: 10 * MiB,

    maxFilesPerUpload: 5,

    maxBatchBytes: 25 * MiB,

    maxAttachmentsPerTicket: 20,

    maxFilenameBytes: 255
});


export const ALLOWED_ATTACHMENT_TYPES = Object.freeze({

    '.png': 'image/png',

    '.jpg': 'image/jpeg',

    '.jpeg': 'image/jpeg',

    '.webp': 'image/webp',

    '.pdf': 'application/pdf',

    '.txt': 'text/plain',

    '.csv': 'text/csv',

    '.log': 'text/plain'
});


export const ATTACHMENT_VISIBILITIES = Object.freeze([
    'public',
    'internal'
]);
