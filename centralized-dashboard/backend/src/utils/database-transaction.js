/**
 * Roll back a failed transaction and preserve
 * both errors when rollback itself fails.
 *
 * The caller must release the client with
 * releaseError in its finally block.
 */
export async function rollbackTransaction(
    client,
    originalError
) {
    try {
        await client.query('ROLLBACK');

        return {
            error: originalError,
            releaseError: undefined
        };

    } catch (rollbackError) {

        return {
            error: new AggregateError(
                [originalError, rollbackError],
                'Database transaction and rollback failed'
            ),

            releaseError: rollbackError
        };
    }
}
