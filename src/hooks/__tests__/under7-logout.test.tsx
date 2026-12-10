import { renderHook } from '@testing-library/react';
import {
    account_list$,
    authData$,
    isAuthorized$,
} from '@/external/bot-skeleton/services/api/observables/connection-status-stream';
import { DerivWSAccountsService } from '@/services/derivws-accounts.service';
import { under7DemoAccountVerification } from '../../ai-lab/under7/under7-demo-account-verification';
import { subscribeUnder7AuthorizationEvents } from '@/services/under7-authorization-events';
import { useLogout } from '../useLogout';

jest.mock('@/hooks/useStore', () => ({
    useStore: jest.fn(),
}));

jest.mock('@/services/derivws-accounts.service', () => ({
    DerivWSAccountsService: {
        fetchFreshAccountsForUnder7: jest.fn(),
    },
}));

import { useStore } from '@/hooks/useStore';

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
    localStorage.setItem('authToken', 'legacy-token');
    localStorage.setItem('accountsList', '{}');
    localStorage.setItem('clientAccounts', '{}');
    localStorage.setItem('client.country', 'US');
    localStorage.setItem('callback_token', 'callback');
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

describe('useLogout canonical cleanup integration', () => {
    beforeEach(() => {
        jest.clearAllMocks();
        localStorage.clear();
        sessionStorage.clear();
        under7DemoAccountVerification.resetForPageUnmount();
    });

    afterEach(() => {
        isAuthorized$.next(false);
        authData$.next(null);
        account_list$.next([]);
    });

    it('clears canonical credentials even if the client store is absent', async () => {
        await prepareVerifiedSession();
        (useStore as jest.Mock).mockReturnValue({});

        const { result } = renderHook(() => useLogout());
        await result.current();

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
        expect(sessionStorage.getItem('deriv_accounts')).toBeNull();
        expect(under7DemoAccountVerification.getResult()?.status).toBe(
            'STALE_RESPONSE',
        );
    });

    it('notifies before the production logout sequence removes canonical credentials', async () => {
        await prepareVerifiedSession();
        const logout = jest.fn().mockResolvedValue(undefined);
        (useStore as jest.Mock).mockReturnValue({ client: { logout } });
        let observedAuthInfo: string | null = null;
        const unsubscribe = subscribeUnder7AuthorizationEvents(event => {
            if (
                event.type === 'AUTH_SESSION_CLEARED' ||
                event.type === 'LOGOUT'
            ) {
                observedAuthInfo = localStorage.getItem('auth_info');
            }
        });

        const { result } = renderHook(() => useLogout());
        await result.current();

        unsubscribe();
        expect(logout).toHaveBeenCalledTimes(1);
        expect(observedAuthInfo).not.toBeNull();
        expect(localStorage.getItem('auth_info')).toBeNull();
        expect(localStorage.getItem('deriv_accounts')).toBeNull();
        expect(localStorage.getItem('session_token')).toBeNull();
    });
});
