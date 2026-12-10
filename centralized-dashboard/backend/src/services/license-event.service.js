import { z } from 'zod';
import { createNotification } from './notification.service.js';

const eventSchema = z.object({
    organizationId: z.string().uuid(),
    licenseId: z.string().uuid(),
    eventId: z.string().uuid(),

    action: z.enum([
        'renewed',
        'suspended',
        'reactivated'
    ])
}).strict();

export async function notifyLicenseEvent(input, db) {
    if (!db || typeof db.query !== 'function') {
        throw new Error('Database transaction connection required');
    }

    const data = eventSchema.parse(input);

    const result = await db.query(`
        SELECT
            o.name AS organization_name,
            l.expires_at,
            l.is_suspended,
            ls.license_status,
            u.id AS recipient_id
        FROM organization_licenses l
        JOIN organizations o
            ON o.id = l.organization_id
        JOIN organization_license_status ls
            ON ls.id = l.id
        JOIN users u
            ON u.organization_id = o.id
        WHERE l.id = $1
        AND o.id = $2
        AND u.role = 'administrator'
        AND u.status = 'active'
    `, [
        data.licenseId,
        data.organizationId
    ]);

    let created = 0;
    let skipped = 0;

    for (const row of result.rows) {
        const expiry = new Date(
            row.expires_at
        ).toISOString();

        const templates = {
            renewed: {
                title: 'Organization license renewed',
                message:
                    `${row.organization_name} license has been renewed. ` +
                    `New expiry: ${expiry}. ` +
                    `Current license status: ${row.license_status}.`
            },

            suspended: {
                title: 'Organization license suspended',
                message:
                    `${row.organization_name} license has been suspended. ` +
                    'Organization business access is restricted.'
            },

            reactivated: {
                title: 'License suspension removed',
                message:
                    `License suspension for ${row.organization_name} has been removed. ` +
                    `Current license status: ${row.license_status}. ` +
                    `Expiry: ${expiry}.`
            }
        };

        const template = templates[data.action];

        const notification = await createNotification({
            organizationId: data.organizationId,
            userId: row.recipient_id,
            type: `license_${data.action}`,
            title: template.title,
            message: template.message,
            deduplicationKey: [
                'license',
                data.licenseId,
                data.action,
                data.eventId
            ].join(':')
        }, db);

        if (notification.created) {
            created++;
        } else {
            skipped++;
        }
    }

    return {
        recipients: result.rowCount,
        created,
        skipped
    };
}
