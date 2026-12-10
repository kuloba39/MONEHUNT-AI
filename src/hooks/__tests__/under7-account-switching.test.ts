import { renderHook } from '@testing-library/react';
import {
    account_list$,
    authData$,
    isAuthorized$,
} from '@/external/bot-skeleton/services/api/observables/connection-status-stream';
import { DerivWSAccountsService } from '@/services/derivws-accounts.service';
import { under7DemoAccountVerification } from '../../ai-lab/under7/under7-demo-account-verification';
import { subscribeUnder7AuthorizationEvents } from '@/services/under7-authorization-events';
import { useAccountSwitching } from '../useAccountSwitching';

jest.mock('@/services/derivws-accounts.service', () => ({
    DerivWSAccountsService: {
        fetchFreshAccountsForUnder7: jest.fn(),
    },
}));

jest.mock('@/components/shared', () => ({
    fiat_currencies_display_order: ['USD', 'EUR'],
    crypto_currencies_display_order: [],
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

describe('useAccountSwitching Under7 mutation path', () => {
    beforeEach(() => {
        jest.clearAllMocks();
        localStorage.clear();
        under7DemoAccountVerification.resetForPageUnmount();
        localStorage.setItem('auth_info', JSON.stringify(authInfo()));
        localStorage.setItem('active_loginid', 'VRTC123');
        localStorage.setItem(
            'accountsList',
            JSON.stringify({ VRTC456: 'legacy-session-token' }),
        );
        localStorage.setItem('clientAccounts', JSON.stringify({}));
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
        window.history.replaceState({}, '', '/?account=DEMO');
    });

    afterEach(() => {
        window.history.replaceState({}, '', '/');
        isAuthorized$.next(false);
        authData$.next(null);
        account_list$.next([]);
    });

    it('publishes session and account replacement before URL account switching storage writes', async () => {
        await under7DemoAccountVerification.verify();
        expect(under7DemoAccountVerification.getResult()?.status).toBe(
            'VERIFIED_DEMO',
        );

        const observed: Array<{
            event: string;
            active: string | null;
            authToken: string | null;
            status: string | null;
        }> = [];
        const unsubscribe = subscribeUnder7AuthorizationEvents(event => {
            if (
                event.type === 'AUTH_SESSION_REPLACED' ||
                event.type === 'SELECTED_ACCOUNT_CHANGED'
            ) {
                observed.push({
                    event: event.type,
                    active: localStorage.getItem('active_loginid'),
                    authToken: localStorage.getItem('authToken'),
                    status:
                        under7DemoAccountVerification.getResult()?.status ??
                        null,
                });
            }
        });

        renderHook(() => useAccountSwitching());

        unsubscribe();
        expect(observed.length).toBeGreaterThan(0);
        expect(observed.every(entry => entry.active === 'VRTC123')).toBe(true);
        expect(observed.every(entry => entry.authToken === null)).toBe(true);
        expect(
            observed.some(entry => entry.status === 'STALE_RESPONSE'),
        ).toBe(true);
        expect(localStorage.getItem('active_loginid')).toBe('VRTC456');
        expect(localStorage.getItem('authToken')).toBe('legacy-session-token');
    });
});
