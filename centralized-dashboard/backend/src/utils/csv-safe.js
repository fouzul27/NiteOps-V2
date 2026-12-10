// Spreadsheet formula injection (finding L3). A CSV cell that starts with
// "=", "+", "-", "@", a tab or a carriage return can run as a formula when
// someone opens the file in Excel or similar. Attachments are served as
// forced downloads, so the file is only opened on the downloader's machine;
// this neutralises such cells on the way out, without touching what is
// stored. Plain negative numbers such as -5 or -1,250.75 are left alone.

const DANGEROUS_START = /^[=+\-@\t]/;
const PLAIN_NUMBER = /^-\d[\d.,]*$/;

function neutraliseField(field) {
    if (PLAIN_NUMBER.test(field)) return field;

    // Spreadsheets look through leading spaces and an opening quote.
    const visible = field.replace(/^\s*"?/, '');

    if (DANGEROUS_START.test(field) || DANGEROUS_START.test(visible)) {
        return `'${field}`;
    }

    return field;
}

// Walks the text once, tracking quoted sections, and returns it with every
// dangerous field prefixed with an apostrophe.
export function neutraliseCsv(text) {
    let output = '';
    let field = '';
    let inQuotes = false;

    const flush = () => {
        // A CRLF line ending belongs to the line, not to the last field.
        const hasCarriageReturn = field.endsWith('\r');
        const core = hasCarriageReturn ? field.slice(0, -1) : field;

        output += neutraliseField(core) + (hasCarriageReturn ? '\r' : '');
        field = '';
    };

    for (let index = 0; index < text.length; index++) {
        const character = text[index];

        if (character === '"') {
            if (inQuotes && text[index + 1] === '"') {
                field += '""';
                index++;
                continue;
            }

            inQuotes = !inQuotes;
            field += character;
            continue;
        }

        if (
            !inQuotes &&
            (character === ',' || character === ';' || character === '\n')
        ) {
            flush();
            output += character;
            continue;
        }

        field += character;
    }

    flush();

    return output;
}

export function neutraliseCsvBuffer(buffer) {
    return Buffer.from(neutraliseCsv(buffer.toString('utf8')), 'utf8');
}
