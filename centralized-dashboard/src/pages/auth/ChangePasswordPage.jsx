import React, { useState, useRef } from 'react';
import { LockKeyhole, AlertCircle } from 'lucide-react';
import { useAuth } from '../../hooks/useAuth.js';

export default function ChangePasswordPage() {

    const { updatePassword, signOut } = useAuth();

    const [currentPassword, setCurrentPassword] =
        useState('');

    const [newPassword, setNewPassword] =
        useState('');

    const [confirmation, setConfirmation] =
        useState('');

    const [error, setError] = useState('');
    const [busy, setBusy] = useState(false);

    const submitting = useRef(false);

    async function handleSubmit(event) {

        event.preventDefault();

        if (submitting.current) return;

        setError('');

        if (
            newPassword.length < 12 ||
            new TextEncoder().encode(newPassword).length > 72
        ) {
            setError(
                'Use at least 12 characters and no more than 72 UTF-8 bytes.'
            );
            return;
        }

        if (newPassword !== confirmation) {
            setError('New passwords do not match.');
            return;
        }

        if (currentPassword === newPassword) {
            setError('Choose a different password.');
            return;
        }

        submitting.current = true;
        setBusy(true);

        try {

            await updatePassword({
                currentPassword,
                newPassword
            });

        } catch (err) {

            setError(
                err.message || 'Unable to change password.'
            );

        } finally {

            setCurrentPassword('');
            setNewPassword('');
            setConfirmation('');
            setBusy(false);
            submitting.current = false;
        }
    }

    async function handleLogout() {

        if (submitting.current) return;

        submitting.current = true;
        setBusy(true);
        setError('');

        try {
            await signOut();
        } catch (err) {
            setError(err.message || 'Unable to sign out.');
        } finally {
            setBusy(false);
            submitting.current = false;
        }
    }

    return (
        <main className="v2-auth">
            <section className="v2-auth-container">

                <div className="v2-auth-brand">
                    <img
                        src="/niteops-logo-trimmed.png"
                        alt="NiteOps"
                    />
                </div>

                <div className="v2-auth-card">

                    <header className="v2-auth-heading">

                        <LockKeyhole
                            size={28}
                            color="#2B6777"
                        />

                        <h1>Change your password</h1>

                        <p>
                            Set a new password before accessing
                            your workspace. You will need to
                            sign in again after updating it.
                        </p>

                    </header>

                    <form onSubmit={handleSubmit}>

                        {[
                            {
                                id: 'current-password',
                                label: 'Current password',
                                value: currentPassword,
                                setter: setCurrentPassword,
                                autoComplete: 'current-password'
                            },
                            {
                                id: 'new-password',
                                label: 'New password',
                                value: newPassword,
                                setter: setNewPassword,
                                autoComplete: 'new-password'
                            },
                            {
                                id: 'confirm-password',
                                label: 'Confirm new password',
                                value: confirmation,
                                setter: setConfirmation,
                                autoComplete: 'new-password'
                            }
                        ].map(field => (
                            <div
                                className="v2-auth-field"
                                key={field.id}
                            >
                                <label htmlFor={field.id}>
                                    {field.label}
                                </label>

                                <div className="v2-auth-input">
                                    <input
                                        id={field.id}
                                        type="password"
                                        value={field.value}
                                        autoComplete={field.autoComplete}
                                        onChange={event =>
                                            field.setter(event.target.value)
                                        }
                                        disabled={busy}
                                        required
                                    />
                                </div>
                            </div>
                        ))}

                        {error && (
                            <div
                                className="v2-auth-error"
                                role="alert"
                            >
                                <AlertCircle size={17} />
                                {error}
                            </div>
                        )}

                        <button
                            className="v2-auth-submit"
                            type="submit"
                            disabled={busy}
                        >
                            {busy
                                ? 'Please wait...'
                                : 'Update password'}
                        </button>

                    </form>

                    <button
                        type="button"
                        className="btn btn-secondary"
                        style={{
                            width: '100%',
                            marginTop: 12,
                            justifyContent: 'center'
                        }}
                        onClick={handleLogout}
                        disabled={busy}
                    >
                        Sign out
                    </button>

                </div>

            </section>
        </main>
    );
}