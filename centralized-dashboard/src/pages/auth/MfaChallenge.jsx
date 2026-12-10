import React, { useState, useRef } from 'react';

import {
    ShieldCheck,
    AlertCircle,
    LoaderCircle,
    ArrowRight
} from 'lucide-react';

import '../../styles/auth.css';

// Second step of sign-in for accounts that use multi-factor login. The
// password was already accepted; no session exists until this succeeds.
export default function MfaChallenge({ challengeToken, onVerify, onCancel }) {

    const [code, setCode] = useState('');
    const [useRecovery, setUseRecovery] = useState(false);
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState('');

    const submitting = useRef(false);

    async function handleSubmit(event) {

        event.preventDefault();

        if (submitting.current) return;

        setError('');

        const value = code.trim();

        if (!useRecovery && !/^\d{6}$/.test(value)) {
            setError('Enter the 6-digit code from your authenticator app.');
            return;
        }

        if (useRecovery && value.length < 8) {
            setError('Enter one of your recovery codes.');
            return;
        }

        submitting.current = true;
        setBusy(true);

        try {

            await onVerify(
                useRecovery
                    ? { challengeToken, recoveryCode: value }
                    : { challengeToken, code: value }
            );

        } catch (err) {

            setError(
                err.status === 429
                    ? 'Too many attempts. Please try again later.'
                    : err.status === 401
                    ? 'That code is not valid or has expired. Try again, or go back and sign in again.'
                    : err.message || 'Unable to verify the code.'
            );

            setCode('');

        } finally {

            setBusy(false);
            submitting.current = false;
        }
    }

    return (
        <main className="v2-auth">

            <section
                className="v2-auth-container"
                aria-labelledby="mfa-heading"
            >

                <div className="v2-auth-brand">
                    <img src="/niteops-logo-trimmed.png" alt="NiteOps" />
                    <p>ENTERPRISE SERVICE DESK</p>
                </div>

                <div className="v2-auth-card">

                    <header className="v2-auth-heading">
                        <h1 id="mfa-heading">Verify it&apos;s you</h1>
                        <p>
                            {useRecovery
                                ? 'Enter one of your single-use recovery codes.'
                                : 'Enter the 6-digit code from your authenticator app.'}
                        </p>
                    </header>

                    <form onSubmit={handleSubmit}>

                        <div className="v2-auth-field">

                            <label htmlFor="mfa-code">
                                {useRecovery ? 'Recovery code' : 'Verification code'}
                            </label>

                            <div className="v2-auth-input">

                                <ShieldCheck size={18} aria-hidden="true" />

                                <input
                                    id="mfa-code"
                                    name="one-time-code"
                                    type="text"
                                    inputMode={useRecovery ? 'text' : 'numeric'}
                                    autoComplete="one-time-code"
                                    autoCapitalize="none"
                                    spellCheck={false}
                                    placeholder={useRecovery ? 'xxxxx-xxxxx' : '123456'}
                                    value={code}
                                    onChange={event => setCode(event.target.value)}
                                    maxLength={useRecovery ? 16 : 6}
                                    disabled={busy}
                                    autoFocus
                                    required
                                />

                            </div>

                        </div>

                        {error && (
                            <div className="v2-auth-error" role="alert">
                                <AlertCircle size={17} />
                                <span>{error}</span>
                            </div>
                        )}

                        <button
                            type="submit"
                            className="v2-auth-submit"
                            disabled={busy}
                        >
                            {busy ? (
                                <>
                                    <LoaderCircle
                                        size={18}
                                        className="v2-auth-spinner"
                                    />
                                    Verifying...
                                </>
                            ) : (
                                <>
                                    Verify
                                    <ArrowRight size={18} />
                                </>
                            )}
                        </button>

                    </form>

                    <div className="v2-mfa-links">
                        <button
                            type="button"
                            className="v2-link-button"
                            disabled={busy}
                            onClick={() => {
                                setUseRecovery(value => !value);
                                setCode('');
                                setError('');
                            }}
                        >
                            {useRecovery
                                ? 'Use my authenticator app'
                                : 'Use a recovery code'}
                        </button>

                        <button
                            type="button"
                            className="v2-link-button"
                            disabled={busy}
                            onClick={onCancel}
                        >
                            Back to sign in
                        </button>
                    </div>

                </div>

            </section>

        </main>
    );
}
