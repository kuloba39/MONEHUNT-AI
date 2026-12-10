import ClientStore from '../client-store';
import {
    account_list$,
    authData$,
    isAuthorized$,
} from '@/external/bot-skeleton/services/api/observables/connection-status-stream';
import { DerivWSAccountsService } from '@/services/derivws-accounts.service';
import { under7DemoAccountVerification } from '../../ai-lab/under7/under7-demo-account-verification';
import { subscribeUnder7AuthorizationEvents } from '@/services/under7-authorization-events';
import { clearDerivApiInstance } from '@/external/bot-skeleton/services/api/appId';
import { api_base } from '@/external/bot-skeleton/services/api/api-base';

jest.mock('@/external/bot-skeleton', () => {
    const observer = {
        register: jest.fn(),
        unregister: jest.fn(),
        getState: jest.fn(() => null),
        setState: jest.fn(),
        emit: jest.fn(),
    };

    return {
        __esModule: true,
        observer,
    };
});

jest.mock('@/external/bot-skeleton/services/api/api-base', () => ({
    api_base: {
        init: jest.fn(async () => undefined),
    },
}));

jest.mock('@/external/bot-skeleton/services/api/appId', () => ({
    clearDerivApiInstance: jest.fn(),
}));

jest.mock('@/services/derivws-accounts.service', () => ({
    DerivWSAccountsService: {
        fetchFreshAccountsForUnder7: jest.fn(),
        clearCache: jest.fn(),
        clearStoredAccounts: jest.fn(),
    },
}));

jest.mock('@/components/shared', () => ({
    isEmptyObject: (value: unknown) =>
        !value || Object.keys(value as object).length === 0,
    isMultipliersOnly: () => false,
    isOptionsBlocked: () => false,
}));

// Cookie removal depends on the deployed document domain, not on auth logic.
jest.mock('@/components/shared/utils/storage/storage', () => ({
    removeCookies: jest.fn(),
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

const authInfo = () => ({
    access_token: 'token-a',
    token_type: 'Bearer',
    expires_in: 3600,
    expires_at: Math.floor(Date.now() / 1000) + 3600,
    scope: 'trade',
    refresh_token: 'refresh',
});

const prepareVerifiedSession = async () => {
    localStorage.setItem('auth_info', JSON.stringify(authInfo()));
    localStorage.setItem('active_loginid', 'VRTC123');
    localStorage.setItem('deriv_accounts', JSON.stringify([demoAccount]));
    localStorage.setItem('session_token', 'session-secret');
    localStorage.setItem('account_type', 'demo');
    sessionStorage.setItem('deriv_accounts', JSON.stringify([demoAccount]));
    authData$.next({
        loginid: 'VRTC123',
        balance: 1000,
        currency: 'USD',
        is_virtual: 1,
    });
    account_list$.next([]);
    isAuthorized$.next(true);
    (DerivWSAccountsService.fetchFreshAccountsForUnder7 as jest.Mock).mockResolvedValue([
        demoAccount,
    ]);
    under7DemoAccountVerification.resetForPageUnmount();
    await under7DemoAccountVerification.verify();
    expect(under7DemoAccountVerification.getResult()?.status).toBe(
        'VERIFIED_DEMO',
    );
};

describe('ClientStore Under7 mutation paths', () => {
    let store: ClientStore;

    beforeEach(() => {
        jest.clearAllMocks();
        localStorage.clear();
        sessionStorage.clear();
        under7DemoAccountVerification.resetForPageUnmount();
        store = new ClientStore({} as any);
    });

    afterEach(() => {
        store.destroy();
        isAuthorized$.next(false);
        authData$.next(null);
        account_list$.next([]);
    });

    it('publishes identity changes before onAuthorizeEvent stores the new selected account', async () => {
        await prepareVerifiedSession();
        let observedActive: string | null = null;
        const events: string[] = [];
        const unsubscribe = subscribeUnder7AuthorizationEvents(event => {
            events.push(event.type);
            if (
                event.type === 'AUTHENTICATED_IDENTITY_CHANGED' ||
                event.type === 'SELECTED_ACCOUNT_CHANGED'
            ) {
                observedActive = localStorage.getItem('active_loginid');
            }
        });

        store.onAuthorizeEvent({
            account_list: [
                {
                    loginid: 'VRTC999',
                    currency: 'USD',
                    is_virtual: 1,
                    balance: 5,
                },
            ],
            current_account: {
                loginid: 'VRTC999',
                currency: 'USD',
                is_virtual: 1,
                balance: 5,
            },
        });

        unsubscribe();
        expect(events).toContain('ACCOUNT_LIST_REPLACED');
        expect(events).toContain('AUTHENTICATED_IDENTITY_CHANGED');
        expect(events).toContain('SELECTED_ACCOUNT_CHANGED');
        expect(observedActive).toBe('VRTC123');
        expect(localStorage.getItem('active_loginid')).toBe('VRTC999');
        expect(under7DemoAccountVerification.getResult()?.status).toBe(
            'STALE_RESPONSE',
        );
    });

    it('invalidates before reconnect reset while preserving canonical credentials', async () => {
        await prepareVerifiedSession();
        store.is_logged_in = true;
        store.setWebSocketLoginId('VRTC123');

        const observed: Array<{
            status: string | null;
            accountType: string | null;
        }> = [];
        const unsubscribe = subscribeUnder7AuthorizationEvents(event => {
            if (event.type === 'AUTHORIZATION_REVOKED') {
                observed.push({
                    status:
                        under7DemoAccountVerification.getResult()?.status ??
                        null,
                    accountType: localStorage.getItem('account_type'),
                });
            }
        });

        await store.regenerateWebSocket();

        unsubscribe();
        expect(observed.length).toBeGreaterThan(0);
        expect(observed[0].status).toBe('STALE_RESPONSE');
        expect(observed[0].accountType).toBe('demo');
        expect(clearDerivApiInstance).toHaveBeenCalled();
        expect(DerivWSAccountsService.clearCache).toHaveBeenCalled();
        expect(api_base.init).toHaveBeenCalledWith(true);
        expect(localStorage.getItem('auth_info')).not.toBeNull();
        expect(localStorage.getItem('active_loginid')).toBe('VRTC123');
        expect(localStorage.getItem('account_type')).toBeNull();
    });

    it('clears canonical credentials, account caches, and identity on logout', async () => {
        await prepareVerifiedSession();
        let observedAuthInfo: string | null = null;
        const unsubscribe = subscribeUnder7AuthorizationEvents(event => {
            if (event.type === 'LOGOUT') {
                observedAuthInfo = localStorage.getItem('auth_info');
            }
        });

        await store.logout();

        unsubscribe();
        expect(observedAuthInfo).not.toBeNull();
        expect(localStorage.getItem('auth_info')).toBeNull();
        expect(localStorage.getItem('deriv_accounts')).toBeNull();
        expect(localStorage.getItem('session_token')).toBeNull();
        expect(localStorage.getItem('active_loginid')).toBeNull();
        expect(localStorage.getItem('account_type')).toBeNull();
        expect(sessionStorage.getItem('deriv_accounts')).toBeNull();
        expect(DerivWSAccountsService.clearStoredAccounts).toHaveBeenCalled();
        expect(DerivWSAccountsService.clearCache).toHaveBeenCalled();
        expect(under7DemoAccountVerification.getResult()?.status).toBe(
            'STALE_RESPONSE',
        );
    });
});
