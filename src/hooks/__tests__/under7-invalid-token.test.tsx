import { renderHook } from '@testing-library/react';
import { observer as globalObserver } from '@/external/bot-skeleton/utils/observer';
import { generateOAuthURL } from '@/components/shared';
import {
    account_list$,
    authData$,
    isAuthorized$,
} from '@/external/bot-skeleton/services/api/observables/connection-status-stream';
import { DerivWSAccountsService } from '@/services/derivws-accounts.service';
import { under7DemoAccountVerification } from '../../ai-lab/under7/under7-demo-account-verification';
import { subscribeUnder7AuthorizationEvents } from '@/services/under7-authorization-events';
import { useInvalidTokenHandler } from '../useInvalidTokenHandler';

jest.mock('@/external/bot-skeleton/utils/observer', () => ({
    observer: {
        register: jest.fn(),
        unregister: jest.fn(),
    },
}));

jest.mock('@/utils/error-logger', () => ({
    ErrorLogger: {
        error: jest.fn(),
    },
}));

jest.mock('@/components/shared', () => ({
    generateOAuthURL: jest.fn(),
}));

jest.mock('@/services/derivws-accounts.service', () => ({
    DerivWSAccountsService: {
        fetchFreshAccountsForUnder7: jest.fn(),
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

const authInfo = () => ({
    access_token: 'token-a',
    token_type: 'Bearer',
    expires_in: 3600,
    expires_at: Math.floor(Date.now() / 1000) + 3600,
    scope: 'trade',
    refresh_token: 'refresh',
});

describe('useInvalidTokenHandler canonical cleanup integration', () => {
    let originalLocation: Location;

    beforeEach(() => {
        jest.clearAllMocks();
        localStorage.clear();
        sessionStorage.clear();
        under7DemoAccountVerification.resetForPageUnmount();
        originalLocation = window.location;
        delete (window as any).location;
        window.location = {
            ...originalLocation,
            replace: jest.fn(),
            reload: jest.fn(),
        } as any;
        (generateOAuthURL as jest.Mock).mockResolvedValue(
            'https://oauth.example.com/authorize',
        );
    });

    afterEach(() => {
        window.location = originalLocation as any;
        isAuthorized$.next(false);
        authData$.next(null);
        account_list$.next([]);
    });

    it('invalidates synchronously and clears canonical credentials before redirecting', async () => {
        localStorage.setItem('auth_info', JSON.stringify(authInfo()));
        localStorage.setItem('active_loginid', 'VRTC123');
        localStorage.setItem('deriv_accounts', JSON.stringify([demoAccount]));
        localStorage.setItem('session_token', 'session-secret');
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
        await under7DemoAccountVerification.verify();
        expect(under7DemoAccountVerification.getResult()?.status).toBe(
            'VERIFIED_DEMO',
        );

        let observedStatus: string | null = null;
        let observedAuthInfo: string | null = null;
        const unsubscribe = subscribeUnder7AuthorizationEvents(event => {
            if (event.type === 'INVALID_TOKEN') {
                observedStatus =
                    under7DemoAccountVerification.getResult()?.status ?? null;
                observedAuthInfo = localStorage.getItem('auth_info');
            }
        });

        renderHook(() => useInvalidTokenHandler());
        const handler = (globalObserver.register as jest.Mock).mock.calls[0][1];
        await handler();

        unsubscribe();
        expect(observedStatus).toBe('STALE_RESPONSE');
        expect(observedAuthInfo).not.toBeNull();
        expect(localStorage.getItem('auth_info')).toBeNull();
        expect(localStorage.getItem('deriv_accounts')).toBeNull();
        expect(localStorage.getItem('session_token')).toBeNull();
        expect(localStorage.getItem('active_loginid')).toBeNull();
        expect(localStorage.getItem('authToken')).toBeNull();
        expect(localStorage.getItem('accountsList')).toBeNull();
        expect(localStorage.getItem('clientAccounts')).toBeNull();
        expect(localStorage.getItem('client.country')).toBeNull();
        expect(localStorage.getItem('callback_token')).toBeNull();
        expect(sessionStorage.getItem('deriv_accounts')).toBeNull();
        expect(window.location.replace).toHaveBeenCalledWith(
            'https://oauth.example.com/authorize',
        );
    });
});
