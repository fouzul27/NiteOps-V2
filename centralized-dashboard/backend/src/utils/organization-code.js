import { randomBytes } from 'node:crypto';

export function generateOrganizationCode(name) {
    if (typeof name !== 'string' || !name.trim()) {
        throw new Error('Organization name is required');
    }

    const prefix = name
        .normalize('NFKD')
        .replace(/[\u0300-\u036f]/g, '')
        .toUpperCase()
        .replace(/[^A-Z0-9]+/g, '-')
        .replace(/^-+|-+$/g, '')
        .slice(0, 30)
        .replace(/-+$/g, '');

    const suffix = randomBytes(6)
        .toString('hex')
        .toUpperCase();

    return `${prefix || 'ORG'}-${suffix}`;
}