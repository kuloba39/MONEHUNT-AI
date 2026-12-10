import { fireEvent, render, screen } from '@testing-library/react';
import AccountSwitcher from '../account-switcher';
import {
    account_list$,
    authData$,
    isAuthorized$,
} from '@/external/bot-skeleton/services/api/observables/connection-status-stream';
import { DerivWSAccountsService } from '@/services/derivws-accounts.service';
import { under7DemoAccountVerification } from '../../../../ai-lab/under7/under7-demo-account-verification';
import { subscribeUnder7AuthorizationEvents } from '@/services/under7-authorization-events';
import { getAuthInfo } from '@/external/deriv-core/auth/storage';

jest.mock('@/hooks/useStore', () => ({
    useStore: jest.fn(),
}));

jest.mock('@/hooks/useApiBase', () => ({
    useApiBase: jest.fn(),
}));

jest.mock('@/external/bot-skeleton/services/api/api-base', () => ({
    api_base: { is_running: false },
}));

jest.mock('@/services/derivws-accounts.service', () => ({
    DerivWSAccountsService: {
        fetchFreshAccountsForUnder7: jest.fn(),
    },
}));

jest.mock('@/components/shared', () => ({
    addComma: (value: string) => value,
    getCurrencyDisplayCode: (currency: string) => currency,
    getDecimalPlaces: () => 2,
    isEmptyObject: (value: unknown) =>
        !value || Object.keys(value as object).length === 0,
}));

jest.mock('@/components/shared_ui/text', () => ({
    __esModule: true,
    default: ({ children }: { children: React.ReactNode }) => (
        <span>{children}</span>
    ),
}));

// Import after mock declarations.
import { useStore } from '@/hooks/useStore';
import { useApiBase } from '@/hooks/useApiBase';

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
    localStorage.setItem('active_loginid', 'VRTC123');
    localStorage.setItem('auth_info', JSON.stringify(authInfo()));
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

describe('AccountSwitcher Under7 mutation path', () => {
    const checkAndRegenerateWebSocket = jest.fn();

    beforeEach(() => {
        jest.clearAllMocks();
        localStorage.clear();
        under7DemoAccountVerification.resetForPageUnmount();
        (useStore as jest.Mock).mockReturnValue({
            client: { checkAndRegenerateWebSocket },
            run_panel: { is_running: false },
        });
        (useApiBase as jest.Mock).mockReturnValue({
            accountList: [
                {
                    loginid: 'VRTC123',
                    currency: 'USD',
                    balance: 1000,
                    is_virtual: 1,
                },
                {
                    loginid: 'VRTC456',
                    currency: 'USD',
                    balance: 500,
                    is_virtual: 1,
                },
            ],
            activeLoginid: 'VRTC123',
        });
    });

    afterEach(() => {
        isAuthorized$.next(false);
        authData$.next(null);
        account_list$.next([]);
    });

    it('publishes the selected-account change before storage, then regenerates the socket', async () => {
        await prepareVerifiedSession();
        let observedActive: string | null = null;
        const unsubscribe = subscribeUnder7AuthorizationEvents(event => {
            if (event.type === 'SELECTED_ACCOUNT_CHANGED') {
                observedActive = localStorage.getItem('active_loginid');
            }
        });

        render(
            <AccountSwitcher
                activeAccount={{
                    currency: 'USD',
                    isVirtual: false,
                    balance: '1000',
                } as any}
            />,
        );

        fireEvent.click(screen.getByTestId('dt_acc_info'));
        const options = screen.getAllByRole('option');
        fireEvent.click(options[1]);

        unsubscribe();
        expect(observedActive).toBe('VRTC123');
        expect(localStorage.getItem('active_loginid')).toBe('VRTC456');
        expect(checkAndRegenerateWebSocket).toHaveBeenCalledTimes(1);
        expect(under7DemoAccountVerification.getResult()?.status).toBe(
            'STALE_RESPONSE',
        );
        expect(getAuthInfo()).not.toBeNull();
    });
});
