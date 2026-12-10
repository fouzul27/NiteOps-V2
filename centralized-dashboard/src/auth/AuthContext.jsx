import React, {
    createContext,
    useState,
    useEffect,
    useCallback,
    useRef
} from 'react';

import * as authApi from '../api/auth.js';
import { isValidRole } from '../config/roles.js';

export const AuthContext = createContext(null);

function validateUser(user) {

    if (
        !user ||
        typeof user.id !== 'string' ||
        !isValidRole(user.role)
    ) {
        throw new Error('Invalid account session.');
    }

    if (
        user.role !== 'super_admin' &&
        !user.organizationId
    ) {
        throw new Error('Invalid organization session.');
    }

    return user;
}

export function AuthProvider({ children }) {

    const [user, setUser] = useState(null);

    const [initializing, setInitializing] =
        useState(true);

    const [sessionError, setSessionError] =
        useState('');

    const [sessionExpired, setSessionExpired] =
        useState(false);

    const operation = useRef(0);

    const busy = useRef(false);

    const refreshSession = useCallback(async (signal) => {

        const current = ++operation.current;

        setSessionError('');
        setSessionExpired(false);

        try {

            const response =
                await authApi.getSession(signal);

            const account = validateUser(response.user);

            if (current === operation.current) {
                setUser(account);
            }

            return account;

        } catch (error) {

            if (error.name === 'AbortError') {
                return null;
            }

            if (current !== operation.current) {
                return null;
            }

            setUser(null);

            if (error.status !== 401) {
                setSessionError(
                    error.message ||
                    'Unable to verify your session.'
                );
            }

            return null;

        } finally {

            if (
                current === operation.current &&
                !signal?.aborted
            ) {
                setInitializing(false);
            }
        }

    }, []);

    useEffect(() => {

        const controller = new AbortController();

        refreshSession(controller.signal);

        const handleSessionExpired = () => {
            operation.current++;
            setUser(null);
            setSessionError('');
            setSessionExpired(true);
            setInitializing(false);
        };

        window.addEventListener('niteops:session-expired', handleSessionExpired);

        return () => {

            operation.current++;

            controller.abort();

            window.removeEventListener('niteops:session-expired', handleSessionExpired);
        };

    }, [refreshSession]);

    const signIn = useCallback(async (credentials) => {

        if (busy.current) {
            throw new Error(
                'An authentication request is already running.'
            );
        }

        busy.current = true;

        const current = ++operation.current;

        setSessionError('');
        setSessionExpired(false);

        try {

            const response =
                await authApi.login(credentials);

            // The password was right but a second factor is needed. No
            // session exists yet; the login page asks for the code.
            if (response.mfaRequired) {
                return {
                    mfaRequired: true,
                    challengeToken: response.challengeToken
                };
            }

            const account = validateUser(response.user);

            if (current === operation.current) {
                setUser(account);
            }

            return account;

        } finally {

            busy.current = false;

            setInitializing(false);
        }

    }, []);

    const completeMfa = useCallback(async (payload) => {

        if (busy.current) {
            throw new Error(
                'An authentication request is already running.'
            );
        }

        busy.current = true;

        const current = ++operation.current;

        try {

            const response = await authApi.verifyMfa(payload);

            const account = validateUser(response.user);

            if (current === operation.current) {
                setUser(account);
            }

            return account;

        } finally {

            busy.current = false;
        }

    }, []);

    const signOut = useCallback(async () => {

        if (busy.current) {
            throw new Error(
                'An authentication request is already running.'
            );
        }

        busy.current = true;

        operation.current++;

        try {

            await authApi.logout();

            setUser(null);

            setSessionError('');

        } catch (error) {

            if (error.status === 401) {

                setUser(null);

                setSessionError('');

                return;
            }

            setSessionError(
                'Unable to confirm logout. Please try again.'
            );

            throw error;

        } finally {

            busy.current = false;
        }

    }, []);

    const updatePassword = useCallback(async (credentials) => {

        if (busy.current) {
            throw new Error(
                'An authentication request is already running.'
            );
        }

        busy.current = true;

        operation.current++;

        try {

            await authApi.changePassword(credentials);

            setUser(null);

            setSessionError('');

        } finally {

            busy.current = false;
        }

    }, []);

    return (
        <AuthContext.Provider
            value={{
                user,
                initializing,
                sessionError,
                sessionExpired,
                isAuthenticated: Boolean(user),
                mustChangePassword:
                    user?.mustChangePassword === true,
                signIn,
                completeMfa,
                signOut,
                updatePassword,
                refreshSession
            }}
        >
            {children}
        </AuthContext.Provider>
    );
}