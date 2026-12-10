import WorkspacePage from './pages/WorkspacePage.jsx';
import React, { useState } from 'react';

import {
    LoaderCircle,
    AlertCircle
} from 'lucide-react';

import { AuthProvider } from './auth/AuthContext.jsx';
import { useAuth } from './hooks/useAuth.js';

import LoginPage from './pages/auth/LoginPage.jsx';

import ChangePasswordPage
    from './pages/auth/ChangePasswordPage.jsx';
import MfaEnrollmentPage
    from './pages/auth/MfaEnrollmentPage.jsx';

function SessionLoading() {

    return (
        <main className="v2-auth">

            <section className="v2-auth-container" aria-label="Session verification">
                <div className="v2-auth-card" role="status" style={{ display: 'grid', gap: '14px', justifyItems: 'center', textAlign: 'center' }}>
                    <LoaderCircle
                        size={30}
                        color="#2B6777"
                        className="v2-auth-spinner"
                    />
                    <span className="niteops-skeleton h-md w-70" />
                    <span className="niteops-skeleton h-sm w-50" />
                    <p style={{ margin: 0, color: '#64748B', fontSize: '13px' }}>Verifying your session…</p>
                </div>
            </section>

        </main>
    );
}

function SessionUnavailable() {

    const { sessionError, refreshSession } = useAuth();

    const [retrying, setRetrying] = useState(false);

    async function retry() {

        setRetrying(true);

        try {
            await refreshSession();
        } finally {
            setRetrying(false);
        }
    }

    return (
        <main className="v2-auth">

            <section className="v2-auth-container">

                <div className="v2-auth-card">

                    <AlertCircle
                        size={28}
                        color="#D97706"
                    />

                    <h2>Connection unavailable</h2>

                    <p role="alert">{sessionError}</p>

                    <button
                        className="v2-auth-submit"
                        onClick={retry}
                        disabled={retrying}
                    >
                        {retrying
                            ? 'Connecting...'
                            : 'Try again'}
                    </button>

                </div>

            </section>

        </main>
    );
}

function Application() {

    const {
        user,
        initializing,
        sessionError,
        sessionExpired,
        mustChangePassword,
        signIn,
        completeMfa
    } = useAuth();

    if (initializing) {
        return <SessionLoading />;
    }

    if (!user && sessionError) {
        return <SessionUnavailable />;
    }

    if (!user) {
        return <LoginPage onLogin={signIn} onVerifyMfa={completeMfa} sessionExpired={sessionExpired} />;
    }

    if (mustChangePassword) {
        return <ChangePasswordPage />;
    }

    if (user.mfaEnrollmentRequired) {
        return <MfaEnrollmentPage />;
    }

    return <WorkspacePage />;
}

export default function App() {

    return (
        <AuthProvider>
            <Application />
        </AuthProvider>
    );
}