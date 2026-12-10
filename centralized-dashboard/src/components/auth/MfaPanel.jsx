import React, { useCallback, useEffect, useState } from 'react';
import QRCode from 'qrcode';

import { ShieldCheck, AlertCircle, LoaderCircle } from 'lucide-react';

import * as authApi from '../../api/auth.js';

import '../../styles/auth.css';

function messageFor(error) {
    return error.status === 429
        ? 'Too many attempts. Please try again later.'
        : error.message || 'Something went wrong.';
}

function RecoveryCodes({ codes, onDone }) {

    return (
        <div className="v2-mfa-block">
            <h3>Save your recovery codes</h3>
            <p className="v2-muted">
                Each code works once if you lose your authenticator. They
                are shown only now. Store them somewhere safe, such as a
                password manager.
            </p>
            <ul className="v2-mfa-codes">
                {codes.map(code => <li key={code}><code>{code}</code></li>)}
            </ul>
            <button type="button" className="v2-auth-submit" onClick={onDone}>
                I have saved them
            </button>
        </div>
    );
}

function ProofForm({ title, action, danger, onSubmit, onCancel }) {

    const [password, setPassword] = useState('');
    const [code, setCode] = useState('');
    const [useRecovery, setUseRecovery] = useState(false);
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState('');

    async function submit(event) {

        event.preventDefault();
        setError('');
        setBusy(true);

        try {
            await onSubmit({
                password,
                ...(useRecovery
                    ? { recoveryCode: code.trim() }
                    : { code: code.trim() })
            });
        } catch (err) {
            setError(messageFor(err));
            setBusy(false);
        }
    }

    return (
        <form onSubmit={submit} className="v2-mfa-block">
            <h3>{title}</h3>

            <label htmlFor="mfa-proof-password">Password</label>
            <input
                id="mfa-proof-password"
                type="password"
                autoComplete="current-password"
                value={password}
                onChange={event => setPassword(event.target.value)}
                disabled={busy}
                required
            />

            <label htmlFor="mfa-proof-code">
                {useRecovery ? 'Recovery code' : 'Authenticator code'}
            </label>
            <input
                id="mfa-proof-code"
                type="text"
                inputMode={useRecovery ? 'text' : 'numeric'}
                autoComplete="one-time-code"
                maxLength={useRecovery ? 16 : 6}
                value={code}
                onChange={event => setCode(event.target.value)}
                disabled={busy}
                required
            />

            <button
                type="button"
                className="v2-link-button"
                onClick={() => { setUseRecovery(value => !value); setCode(''); }}
            >
                {useRecovery ? 'Use authenticator code' : 'Use a recovery code'}
            </button>

            {error && (
                <div className="v2-auth-error" role="alert">
                    <AlertCircle size={17} /><span>{error}</span>
                </div>
            )}

            <div className="v2-mfa-actions">
                <button
                    type="submit"
                    className={danger ? 'v2-auth-submit v2-danger' : 'v2-auth-submit'}
                    disabled={busy}
                >
                    {busy ? 'Working...' : action}
                </button>
                <button
                    type="button"
                    className="v2-link-button"
                    onClick={onCancel}
                    disabled={busy}
                >
                    Cancel
                </button>
            </div>
        </form>
    );
}

// Set up, review and manage multi-factor login for the signed-in account.
export default function MfaPanel({ onChanged }) {

    const [status, setStatus] = useState(null);
    const [loadError, setLoadError] = useState('');
    const [setup, setSetup] = useState(null);
    const [qr, setQr] = useState('');
    const [code, setCode] = useState('');
    const [recoveryCodes, setRecoveryCodes] = useState(null);
    const [mode, setMode] = useState(null);
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState('');

    const load = useCallback(async () => {
        try {
            const response = await authApi.getMfaStatus();
            setStatus(response.mfa);
            setLoadError('');
        } catch (err) {
            setLoadError(messageFor(err));
        }
    }, []);

    useEffect(() => { load(); }, [load]);

    async function begin() {

        setBusy(true);
        setError('');

        try {
            const response = await authApi.startMfaSetup();
            setSetup(response);
            setQr(await QRCode.toDataURL(response.otpauthUri, { margin: 1, width: 192 }));
        } catch (err) {
            setError(err.code === 'MFA_NOT_CONFIGURED'
                ? 'Multi-factor login is not configured on this server yet. Ask your administrator.'
                : messageFor(err));
        } finally {
            setBusy(false);
        }
    }

    async function confirm(event) {

        event.preventDefault();
        setBusy(true);
        setError('');

        try {
            const response = await authApi.enableMfa(code.trim());
            setRecoveryCodes(response.recoveryCodes);
            setSetup(null);
            setQr('');
            setCode('');
        } catch (err) {
            setError(err.code === 'INVALID_MFA_CODE'
                ? 'That code is not valid. Check the time on your phone and try the next code.'
                : messageFor(err));
        } finally {
            setBusy(false);
        }
    }

    async function finish() {
        setRecoveryCodes(null);
        setMode(null);
        await load();
        onChanged?.();
    }

    if (loadError) {
        return <div className="v2-auth-error" role="alert"><AlertCircle size={17} /><span>{loadError}</span></div>;
    }

    if (!status) {
        return <p className="v2-muted"><LoaderCircle size={16} className="v2-auth-spinner" /> Loading...</p>;
    }

    if (recoveryCodes) {
        return <RecoveryCodes codes={recoveryCodes} onDone={finish} />;
    }

    if (setup) {
        return (
            <form onSubmit={confirm} className="v2-mfa-block">
                <h3>Scan this code with your authenticator app</h3>
                <p className="v2-muted">
                    Use Google Authenticator, Microsoft Authenticator, 1Password or
                    any TOTP app. Then enter the 6-digit code it shows.
                </p>
                {qr && <img src={qr} alt="QR code for your authenticator app" width="192" height="192" />}
                <p className="v2-muted">
                    Can&apos;t scan? Enter this key manually: <code>{setup.secret}</code>
                </p>

                <label htmlFor="mfa-enable-code">Verification code</label>
                <input
                    id="mfa-enable-code"
                    type="text"
                    inputMode="numeric"
                    autoComplete="one-time-code"
                    maxLength={6}
                    value={code}
                    onChange={event => setCode(event.target.value)}
                    disabled={busy}
                    required
                />

                {error && <div className="v2-auth-error" role="alert"><AlertCircle size={17} /><span>{error}</span></div>}

                <div className="v2-mfa-actions">
                    <button type="submit" className="v2-auth-submit" disabled={busy || code.trim().length !== 6}>
                        Turn on multi-factor login
                    </button>
                    <button type="button" className="v2-link-button" onClick={() => { setSetup(null); setQr(''); setCode(''); }}>
                        Cancel
                    </button>
                </div>
            </form>
        );
    }

    if (!status.enabled) {
        return (
            <div className="v2-mfa-block">
                <p>
                    <ShieldCheck size={16} /> Multi-factor login is <strong>off</strong>.
                    {status.requiredForRole && ' Your role requires it.'}
                </p>
                {error && <div className="v2-auth-error" role="alert"><AlertCircle size={17} /><span>{error}</span></div>}
                <button type="button" className="v2-auth-submit" onClick={begin} disabled={busy || !status.configured}>
                    Set up multi-factor login
                </button>
                {!status.configured && (
                    <p className="v2-muted">Not configured on this server (missing MFA_ENCRYPTION_KEY).</p>
                )}
            </div>
        );
    }

    if (mode === 'disable' || mode === 'regenerate') {
        const regenerate = mode === 'regenerate';

        return (
            <ProofForm
                title={regenerate ? 'Generate new recovery codes' : 'Turn off multi-factor login'}
                action={regenerate ? 'Generate new codes' : 'Turn off'}
                danger={!regenerate}
                onCancel={() => setMode(null)}
                onSubmit={async proof => {
                    if (regenerate) {
                        const response = await authApi.regenerateRecoveryCodes(proof);
                        setRecoveryCodes(response.recoveryCodes);
                    } else {
                        await authApi.disableMfa(proof);
                        await finish();
                    }
                }}
            />
        );
    }

    return (
        <div className="v2-mfa-block">
            <p>
                <ShieldCheck size={16} /> Multi-factor login is <strong>on</strong>.
                You have {status.recoveryCodesRemaining} unused recovery code
                {status.recoveryCodesRemaining === 1 ? '' : 's'}.
            </p>
            <div className="v2-mfa-actions">
                <button type="button" className="v2-link-button" onClick={() => setMode('regenerate')}>
                    Get new recovery codes
                </button>
                {!status.requiredForRole && (
                    <button type="button" className="v2-link-button" onClick={() => setMode('disable')}>
                        Turn off
                    </button>
                )}
            </div>
        </div>
    );
}
