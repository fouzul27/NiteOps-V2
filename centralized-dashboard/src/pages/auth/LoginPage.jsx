import React, { useState, useRef } from 'react';

import {
    User,
    LockKeyhole,
    Eye,
    EyeOff,
    ArrowRight,
    ShieldCheck,
    AlertCircle,
    LoaderCircle
} from 'lucide-react';

import MfaChallenge from './MfaChallenge.jsx';

import '../../styles/auth.css';

export default function LoginPage({ onLogin, onVerifyMfa, sessionExpired = false }) {

    const [identifier, setIdentifier] = useState('');
    const [password, setPassword] = useState('');
    const [visible, setVisible] = useState(false);
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState('');
    const [challengeToken, setChallengeToken] = useState(null);

    const submitting = useRef(false);

    async function handleSubmit(event) {

        event.preventDefault();

        if (submitting.current) return;

        setError('');

        if (identifier.trim().length < 3) {
            setError('Enter a valid username or email.');
            return;
        }

        if (!password) {
            setError('Enter your password.');
            return;
        }

        if (
            new TextEncoder().encode(password).length > 72
        ) {
            setError('Password exceeds the allowed length.');
            return;
        }

        submitting.current = true;
        setBusy(true);

        try {

            const credentials = {
                identifier: identifier.trim(),
                password
            };

            // The server answers 503 AUTH_BUSY during a login wave and the
            // request is not counted against the attempt limits, so retry
            // a few times with jitter before asking the user to try again.
            for (let attempt = 0; ; attempt++) {
                try {
                    const outcome = await onLogin(credentials);

                    if (outcome?.mfaRequired) {
                        setChallengeToken(outcome.challengeToken);
                    }

                    break;
                } catch (retryError) {
                    if (
                        retryError.status !== 503 ||
                        retryError.code !== 'AUTH_BUSY' ||
                        attempt >= 3
                    ) {
                        throw retryError;
                    }

                    await new Promise(resolve => setTimeout(
                        resolve,
                        2000 + Math.random() * 3000
                    ));
                }
            }

        } catch (err) {

            setError(
                err.status === 429
                    ? 'Too many attempts. Please try again later.'
                    : err.status === 503
                    ? 'Service is busy. Please try again shortly.'
                    : err.status === 401
                    ? 'Invalid username or password.'
                    : err.message || 'Unable to sign in.'
            );

        } finally {

            setPassword('');
            setVisible(false);
            setBusy(false);
            submitting.current = false;
        }
    }

    if (challengeToken) {
        return (
            <MfaChallenge
                challengeToken={challengeToken}
                onVerify={onVerifyMfa}
                onCancel={() => setChallengeToken(null)}
            />
        );
    }

    return (
        <main className="v2-auth">

            <section
                className="v2-auth-container"
                aria-labelledby="login-heading"
            >

                <div className="v2-auth-brand v2-login-brand">

                    <img
                        src="/niteops-logo-trimmed.png"
                        alt="NiteOps"
                    />

                    <p>ENTERPRISE SERVICE DESK</p>

                </div>

                <div className="v2-auth-card">

                    <header className="v2-auth-heading">

                        <h1 id="login-heading">
                            Welcome back
                        </h1>

                        <p>
                            Sign in to your NiteOps workspace.
                        </p>

                    </header>

                    {sessionExpired && !error && (
                        <div className="v2-auth-error" role="status" style={{ marginBottom: '16px', marginTop: 0, background: '#FFFBEB', borderColor: '#FDE68A', color: '#92400E' }}>
                            <AlertCircle size={17} style={{ color: '#D97706' }} />
                            <span>Your session expired. Please sign in again.</span>
                        </div>
                    )}

                    <form onSubmit={handleSubmit}>

                        <div className="v2-auth-field">

                            <label htmlFor="login-identifier">
                                Username or email
                            </label>

                            <div className="v2-auth-input">

                                <User size={18} aria-hidden="true" />

                                <input
                                    id="login-identifier"
                                    name="username"
                                    type="text"
                                    autoComplete="username"
                                    autoCapitalize="none"
                                    spellCheck={false}
                                    placeholder="Enter username or email"
                                    value={identifier}
                                    onChange={event =>
                                        setIdentifier(event.target.value)
                                    }
                                    maxLength={254}
                                    disabled={busy}
                                    required
                                />

                            </div>

                        </div>

                        <div className="v2-auth-field">

                            <label htmlFor="login-password">
                                Password
                            </label>

                            <div className="v2-auth-input">

                                <LockKeyhole
                                    size={18}
                                    aria-hidden="true"
                                />

                                <input
                                    id="login-password"
                                    name="password"
                                    type={visible ? 'text' : 'password'}
                                    autoComplete="current-password"
                                    placeholder="Enter your password"
                                    value={password}
                                    onChange={event =>
                                        setPassword(event.target.value)
                                    }
                                    disabled={busy}
                                    required
                                />

                                <button
                                    type="button"
                                    className="v2-password-toggle"
                                    aria-label={
                                        visible
                                            ? 'Hide password'
                                            : 'Show password'
                                    }
                                    aria-pressed={visible}
                                    disabled={busy}
                                    onClick={() =>
                                        setVisible(value => !value)
                                    }
                                >

                                    {visible
                                        ? <EyeOff size={18} />
                                        : <Eye size={18} />
                                    }

                                </button>

                            </div>

                        </div>

                        {error && (
                            <div
                                className="v2-auth-error"
                                role="alert"
                            >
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
                                    Signing in...
                                </>
                            ) : (
                                <>
                                    Sign in
                                    <ArrowRight size={18} />
                                </>
                            )}

                        </button>

                    </form>

                    <div className="v2-auth-security">

                        <ShieldCheck size={16} />

                        <span>Secure account access</span>

                    </div>

                </div>

                <footer className="v2-auth-footer">
                    NiteOps V2 &middot; NitechSpark
                </footer>

            </section>

        </main>
    );
}