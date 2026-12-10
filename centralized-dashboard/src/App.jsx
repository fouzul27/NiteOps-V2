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

            <div
                role="status"
                style={{ textAlign: 'center' }}
            >
                <LoaderCircle
                    size={32}
                    color="#00D6D0"
                    className="v2-auth-spinner"
                />

                <p>Verifying your session...</p>
            </div>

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
                        color="#F59E0B"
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
        return <LoginPage onLogin={signIn} onVerifyMfa={completeMfa} />;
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