import {
    account_list$,
    authData$,
    isAuthorized$,
} from '@/external/bot-skeleton/services/api/observables/connection-status-stream';
import Cookies from 'js-cookie';
// The repository tracks an empty `api-base.js` beside `api-base.ts`. Jest's
// extension order prefers `.js`, so name the implementation explicitly here.
import { api_base } from '@/external/bot-skeleton/services/api/api-base.ts';
import {
    clearAllAuthData,
    clearCSRFToken,
    getAuthInfo,
    setAccountType,
    setActiveLoginId,
    storeCSRFToken,
    storeCodeVerifier,
} from '@/external/deriv-core/auth/storage';
import { handleOAuthCallback, refreshAccessToken } from '@/external/deriv-core/auth/oauth';
import { DerivWSAccountsService } from '@/services/derivws-accounts.service';
import { under7DemoAccountVerification } from '../../ai-lab/under7/under7-demo-account-verification';
import { setSessionToken } from '@/utils/session-token-utils';
import {
    getUnder7AuthorizationRevision,
    subscribeUnder7AuthorizationEvents,
} from '../under7-authorization-events';

jest.mock('@/services/derivws-accounts.service', () => ({
    DerivWSAccountsService: {
        fetchFreshAccountsForUnder7: jest.fn(),
        getStoredAccounts: jest.fn(() => null),
        storeAccounts: jest.fn(),
        clearStoredAccounts: jest.fn(),
        clearCache: jest.fn(),
        fetchAccountsList: jest.fn(),
    },
}));

const demoAccount = {
    account_id: 'VRTC123',
    balance: '1000',
    currency: 'USD',
    group: 'demo',
    status: 'active',
    account_type: 'demo' as const,
    is_virtual: 1 as const,
};

const authInfo = (accessToken = 'token-a') => ({
    access_token: accessToken,
    token_type: 'Bearer',
    expires_in: 3600,
    expires_at: Math.floor(Date.now() / 1000) + 3600,
    scope: 'trade',
    refresh_token: 'refresh-token',
});

const seedSession = (loginid = 'VRTC123', accessToken = 'token-a') => {
    localStorage.setItem('auth_info', JSON.stringify(authInfo(accessToken)));
    localStorage.setItem('active_loginid', loginid);
    localStorage.setItem('deriv_accounts', JSON.stringify([demoAccount]));
    localStorage.setItem('session_token', 'session-secret');
    authData$.next({
        loginid,
        balance: 1000,
        currency: 'USD',
        is_virtual: 1,
    });
    account_list$.next([]);
    isAuthorized$.next(true);
};

const prepareVerification = async () => {
    (DerivWSAccountsService.fetchFreshAccountsForUnder7 as jest.Mock).mockResolvedValue([
        demoAccount,
    ]);
    under7DemoAccountVerification.resetForPageUnmount();
    await under7DemoAccountVerification.verify();
    expect(under7DemoAccountVerification.getResult()?.status).toBe('VERIFIED_DEMO');
};

describe('Under7 production authentication mutation paths', () => {
    beforeEach(() => {
        jest.clearAllMocks();
        localStorage.clear();
        sessionStorage.clear();
        (api_base as any).api = null;
        api_base.has_active_symbols = false;
        isAuthorized$.next(false);
        authData$.next(null);
        account_list$.next([]);
        seedSession();
        (DerivWSAccountsService.getStoredAccounts as jest.Mock).mockReturnValue([
            demoAccount,
        ]);
    });

    afterEach(() => {
        under7DemoAccountVerification.resetForPageUnmount();
        jest.restoreAllMocks();
        isAuthorized$.next(false);
        authData$.next(null);
        account_list$.next([]);
    });

    it('does not invalidate fresh evidence for account_type presentation changes', async () => {
        await prepareVerification();

        setAccountType('real');

        expect(localStorage.getItem('account_type')).toBe('real');
        expect(under7DemoAccountVerification.getResult()?.status).toBe(
            'VERIFIED_DEMO',
        );
    });

    it('invalidates fresh evidence synchronously when the selected account changes', async () => {
        await prepareVerification();
        let observedActive: string | null = null;

        const unsubscribe = subscribeUnder7AuthorizationEvents(event => {
            if (event.type === 'SELECTED_ACCOUNT_CHANGED') {
                observedActive = localStorage.getItem('active_loginid');
            }
        });

        setActiveLoginId('VRTC999');

        unsubscribe();
        expect(observedActive).toBe('VRTC123');
        expect(localStorage.getItem('active_loginid')).toBe('VRTC999');
        expect(under7DemoAccountVerification.getResult()?.status).toBe(
            'STALE_RESPONSE',
        );
    });

    it('invalidates synchronously at the session_token replacement boundary without exposing the token', async () => {
        await prepareVerification();
        const observed: Array<string | null> = [];
        const events: unknown[] = [];
        let observedStatus: string | null = null;

        const unsubscribe = subscribeUnder7AuthorizationEvents(event => {
            events.push(event);
            if (event.type === 'AUTH_SESSION_REPLACED') {
                observed.push(localStorage.getItem('session_token'));
                observedStatus =
                    under7DemoAccountVerification.getResult()?.status ?? null;
            }
        });

        setSessionToken('replacement-secret');

        unsubscribe();
        expect(observed).toEqual(['session-secret']);
        expect(observedStatus).toBe('STALE_RESPONSE');
        expect(localStorage.getItem('session_token')).toBe('replacement-secret');
        expect(JSON.stringify(events)).not.toContain('replacement-secret');
    });

    it('invalidates synchronously before OAuth refresh replaces auth_info', async () => {
        await prepareVerification();
        const revisionBefore = getUnder7AuthorizationRevision();
        const observed: Array<{
            authInfo: string | null;
            status: string | null;
        }> = [];

        global.fetch = jest.fn().mockResolvedValue({
            ok: true,
            json: async () => ({
                access_token: 'token-b',
                token_type: 'Bearer',
                expires_in: 3600,
                expires_at: Math.floor(Date.now() / 1000) + 3600,
                scope: 'trade',
                refresh_token: 'refresh-b',
            }),
        });

        const unsubscribe = subscribeUnder7AuthorizationEvents(event => {
            if (event.type === 'AUTH_SESSION_REPLACED') {
                observed.push({
                    authInfo: localStorage.getItem('auth_info'),
                    status:
                        under7DemoAccountVerification.getResult()?.status ??
                        null,
                });
            }
        });

        await refreshAccessToken('refresh-token', 'client-id');

        unsubscribe();
        expect(observed).toHaveLength(1);
        expect(JSON.parse(observed[0].authInfo!).access_token).toBe('token-a');
        expect(observed[0].status).toBe('STALE_RESPONSE');
        expect(getAuthInfo()?.access_token).toBe('token-b');
        expect(getUnder7AuthorizationRevision()).toBeGreaterThan(revisionBefore);
    });

    it('invalidates synchronously before a successful OAuth callback replaces auth_info', async () => {
        await prepareVerification();
        storeCSRFToken('csrf-state');
        storeCodeVerifier('code-verifier');

        global.fetch = jest.fn().mockResolvedValue({
            ok: true,
            json: async () => ({
                access_token: 'token-callback',
                token_type: 'Bearer',
                expires_in: 3600,
                expires_at: Math.floor(Date.now() / 1000) + 3600,
                scope: 'trade',
                refresh_token: 'refresh-callback',
            }),
        });

        let observedStatus: string | null = null;
        const unsubscribe = subscribeUnder7AuthorizationEvents(event => {
            if (event.type === 'AUTH_SESSION_REPLACED') {
                observedStatus =
                    under7DemoAccountVerification.getResult()?.status ?? null;
            }
        });

        await handleOAuthCallback(
            'http://localhost/?code=authorization-code&state=csrf-state',
            {
                clientId: 'client-id',
                redirectUri: 'http://localhost',
                scopes: 'trade',
            },
        );

        unsubscribe();
        expect(observedStatus).toBe('STALE_RESPONSE');
        expect(getAuthInfo()?.access_token).toBe('token-callback');
        clearCSRFToken();
    });

    it('clears canonical credentials and cached accounts on an invalid OAuth state', async () => {
        await prepareVerification();
        storeCSRFToken('expected-state');
        storeCodeVerifier('code-verifier');

        await expect(
            handleOAuthCallback(
                'http://localhost/?code=authorization-code&state=wrong-state',
                {
                    clientId: 'client-id',
                    redirectUri: 'http://localhost',
                    scopes: 'trade',
                },
            ),
        ).rejects.toThrow('CSRF token mismatch');

        expect(getAuthInfo()).toBeNull();
        expect(localStorage.getItem('deriv_accounts')).toBeNull();
        expect(localStorage.getItem('active_loginid')).toBeNull();
        expect(sessionStorage.getItem('deriv_accounts')).toBeNull();
        expect(under7DemoAccountVerification.getResult()?.status).toBe(
            'STALE_RESPONSE',
        );
    });

    it('clears canonical local and session account caches at the canonical cleanup boundary', async () => {
        await prepareVerification();
        sessionStorage.setItem('deriv_accounts', JSON.stringify([demoAccount]));
        localStorage.setItem('account_type', 'demo');
        localStorage.setItem('authToken', 'legacy-token');
        localStorage.setItem('accountsList', '{}');
        localStorage.setItem('clientAccounts', '{}');
        localStorage.setItem('client.country', 'US');
        localStorage.setItem('client_account_details', '[]');
        localStorage.setItem('callback_token', 'callback');
        let observedActive: string | null = null;

        const unsubscribe = subscribeUnder7AuthorizationEvents(event => {
            if (event.type === 'AUTH_SESSION_CLEARED') {
                observedActive = localStorage.getItem('active_loginid');
            }
        });

        clearAllAuthData();

        unsubscribe();
        expect(observedActive).toBe('VRTC123');
        expect(localStorage.getItem('auth_info')).toBeNull();
        expect(localStorage.getItem('deriv_accounts')).toBeNull();
        expect(localStorage.getItem('session_token')).toBeNull();
        expect(localStorage.getItem('active_loginid')).toBeNull();
        expect(localStorage.getItem('account_type')).toBeNull();
        expect(localStorage.getItem('authToken')).toBeNull();
        expect(localStorage.getItem('accountsList')).toBeNull();
        expect(localStorage.getItem('clientAccounts')).toBeNull();
        expect(localStorage.getItem('client.country')).toBeNull();
        expect(localStorage.getItem('client_account_details')).toBeNull();
        expect(localStorage.getItem('callback_token')).toBeNull();
        expect(sessionStorage.getItem('deriv_accounts')).toBeNull();
        expect(under7DemoAccountVerification.getResult()?.status).toBe(
            'STALE_RESPONSE',
        );
    });

    it('removes the account metadata cookie at the canonical cleanup boundary', async () => {
        await prepareVerification();
        Cookies.set('client_information', JSON.stringify({ loginid: 'VRTC123' }), {
            domain: `.${window.location.hostname.split('.').slice(-2).join('.')}`,
        });
        expect(Cookies.get('client_information')).toBeDefined();

        clearAllAuthData();

        expect(Cookies.get('client_information')).toBeUndefined();
        expect(document.cookie).not.toContain('client_information');
        expect(under7DemoAccountVerification.getResult()?.status).toBe(
            'STALE_RESPONSE',
        );
    });

    it('clears canonical credentials on the API-base forced reconnection logout path', async () => {
        await prepareVerification();
        localStorage.setItem('account_type', 'demo');
        localStorage.setItem('authToken', 'legacy-token');
        localStorage.setItem('accountsList', '{}');
        localStorage.setItem('clientAccounts', '{}');
        localStorage.setItem('client.country', 'US');
        localStorage.setItem('callback_token', 'callback');
        (api_base as any).api = { connection: { readyState: 3 } };
        const init = jest.spyOn(api_base, 'init').mockResolvedValue(undefined as any);

        let observedAuthInfo: string | null = null;
        const unsubscribe = subscribeUnder7AuthorizationEvents(event => {
            if (event.type === 'LOGOUT') {
                observedAuthInfo = localStorage.getItem('auth_info');
            }
        });

        for (let attempt = 0; attempt < 5; attempt += 1) {
            api_base.reconnectIfNotConnected();
        }

        unsubscribe();
        expect(init).toHaveBeenCalled();
        expect(observedAuthInfo).not.toBeNull();
        expect(localStorage.getItem('auth_info')).toBeNull();
        expect(localStorage.getItem('deriv_accounts')).toBeNull();
        expect(localStorage.getItem('session_token')).toBeNull();
        expect(localStorage.getItem('active_loginid')).toBeNull();
        expect(localStorage.getItem('account_type')).toBeNull();
        expect(localStorage.getItem('authToken')).toBeNull();
        expect(localStorage.getItem('accountsList')).toBeNull();
        expect(localStorage.getItem('clientAccounts')).toBeNull();
        expect(localStorage.getItem('client.country')).toBeNull();
        expect(localStorage.getItem('callback_token')).toBeNull();
        expect(under7DemoAccountVerification.getResult()?.status).toBe(
            'STALE_RESPONSE',
        );
    });

    it('notifies before the API-base authorization grant selects the new identity', async () => {
        localStorage.setItem('active_loginid', 'VRTC999');
        authData$.next({
            loginid: 'VRTC999',
            balance: 0,
            currency: 'USD',
            is_virtual: 1,
        });
        isAuthorized$.next(false);

        const api = {
            connection: { readyState: 1 },
            balance: jest.fn().mockResolvedValue({
                balance: {
                    balance: 1000,
                    currency: 'USD',
                    loginid: 'VRTC123',
                    country: 'US',
                },
            }),
            send: jest.fn(),
        };
        (api_base as any).api = api;
        api_base.has_active_symbols = true;
        jest.spyOn(api_base, 'subscribe').mockResolvedValue(undefined as any);

        const observed: Array<{
            event: string;
            active: string | null;
        }> = [];
        const unsubscribe = subscribeUnder7AuthorizationEvents(event => {
            if (
                event.type === 'AUTHENTICATED_IDENTITY_CHANGED' ||
                event.type === 'SELECTED_ACCOUNT_CHANGED'
            ) {
                observed.push({
                    event: event.type,
                    active: localStorage.getItem('active_loginid'),
                });
            }
        });

        await api_base.authorizeAndSubscribe();

        unsubscribe();
        expect(observed.length).toBeGreaterThan(0);
        expect(observed.every(entry => entry.active === 'VRTC999')).toBe(true);
        expect(localStorage.getItem('active_loginid')).toBe('VRTC123');
        expect(isAuthorized$.getValue()).toBe(true);
    });
});
