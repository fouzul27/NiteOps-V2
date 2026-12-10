import React from 'react';

import MfaPanel from '../../components/auth/MfaPanel.jsx';
import { useAuth } from '../../hooks/useAuth.js';

import '../../styles/auth.css';

// Shown instead of the workspace when the account's role must use
// multi-factor login and has not set it up yet.
export default function MfaEnrollmentPage() {

    const { refreshSession, signOut } = useAuth();

    return (
        <main className="v2-auth">
            <section className="v2-auth-container" aria-labelledby="mfa-enroll-heading">
                <div className="v2-auth-card">
                    <header className="v2-auth-heading">
                        <h1 id="mfa-enroll-heading">Set up multi-factor login</h1>
                        <p>Your role requires a second step at sign-in. Set it up to continue.</p>
                    </header>

                    <MfaPanel onChanged={() => refreshSession()} />

                    <div className="v2-mfa-links">
                        <button type="button" className="v2-link-button" onClick={() => signOut().catch(() => {})}>
                            Sign out
                        </button>
                    </div>
                </div>
            </section>
        </main>
    );
}
