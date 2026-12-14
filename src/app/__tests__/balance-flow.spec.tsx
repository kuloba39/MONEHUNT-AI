import { act, render, screen } from '@testing-library/react';
import { makeAutoObservable } from 'mobx';
import { observer } from 'mobx-react-lite';
import { Subject } from 'rxjs';
import useActiveAccount from '@/hooks/api/account/useActiveAccount';
import { useStore } from '@/hooks/useStore';
import {
    setAccountList,
    setAuthData,
    setIsAuthorized,
    setIsAuthorizing,
} from '@/external/bot-skeleton/services/api/observables/connection-status-stream';
import type { TAccount } from '@/types/api-types';

const message$ = new Subject<unknown>();

jest.mock('@/external/bot-skeleton', () => ({
    api_base: {
        api: {
            onMessage: () => message$.asObservable(),
        },
        account_info: {},
    },
}));

jest.mock('@/hooks/useLogout', () => ({
    useLogout: () => jest.fn(),
}));

class FakeClient {
    balance = '0';
    balance_loginid = '';
    currency = 'USD';
    all_accounts_balance = null;
    is_logged_in = false;
    is_account_regenerating = false;
    should_hide_header = false;
    is_logging_out = false;

    constructor() {
        makeAutoObservable(this, {}, { autoBind: true });
    }

    reset() {
        this.balance = '0';
        this.balance_loginid = '';
        this.currency = 'USD';
        this.all_accounts_balance = null;
        this.is_logged_in = false;
        this.is_account_regenerating = false;
        this.is_logging_out = false;
    }

    setBalance(balance: string, loginid?: string) {
        this.balance = balance;
        if (loginid !== undefined) {
            this.balance_loginid = loginid;
        }
    }
    setCurrency(currency: string) {
        this.currency = currency;
    }
    setAllAccountsBalance(balance: typeof this.all_accounts_balance) {
        this.all_accounts_balance = balance;
    }
    setLoginId() {}
    setAccountList() {}
    setIsLoggedIn(value: boolean) {
        this.is_logged_in = value;
    }
    logout = jest.fn();
}

const client = new FakeClient();
const common = { setServerTime: jest.fn(), setCurrentLanguage: jest.fn() };

jest.mock('@/hooks/useStore', () => ({
    useStore: () => ({ client, common }),
}));

// eslint-disable-next-line import/first
import CoreStoreProvider from '../CoreStoreProvider';

const BalanceProbe = observer(() => {
    const store = useStore();
    const { data } = useActiveAccount({
        allBalanceData: store.client.all_accounts_balance,
        directBalance: store.client.balance,
        directBalanceLoginid: store.client.balance_loginid,
    });

    return (
        <>
            <div data-testid='probe-balance'>{data?.balance ?? 'undefined'}</div>
            <div data-testid='probe-currency'>{data?.currency ?? ''}</div>
        </>
    );
});

const accounts: TAccount[] = [
    { loginid: 'CR123', currency: 'USD', balance: 100, is_virtual: 0 },
    { loginid: 'CR456', currency: 'EUR', balance: 50, is_virtual: 0 },
];

const authorize = async (loginid: string, accountList: TAccount[]) => {
    await act(async () => {
        setAccountList(accountList);
        setAuthData({
            loginid,
            currency: accountList.find(account => account.loginid === loginid)?.currency ?? 'USD',
            balance: 0,
            is_virtual: 0,
            account_list: accountList,
        });
        setIsAuthorized(true);
        setIsAuthorizing(false);
    });
};

const sendBalance = async (loginid: string, balance: number, currency = 'USD') => {
    await act(async () => {
        message$.next({
            name: 'message',
            data: {
                msg_type: 'balance',
                balance: { balance, currency, loginid },
            },
        });
    });
};

const renderBalance = () =>
    render(
        <CoreStoreProvider>
            <BalanceProbe />
        </CoreStoreProvider>
    );

describe('balance data flow', () => {
    beforeEach(() => {
        client.reset();
        setAccountList([]);
        setAuthData(null);
        setIsAuthorized(false);
        setIsAuthorizing(true);
    });

    it('shows the active account snapshot until a live balance message arrives', async () => {
        renderBalance();

        await authorize('CR123', accounts);

        expect(screen.getByTestId('probe-balance')).toHaveTextContent('100.00');

        act(() => {
            client.setAllAccountsBalance({
                accounts: { CR123: { balance: 100, currency: 'USD' } },
            } as NonNullable<typeof client.all_accounts_balance>);
        });
        await sendBalance('CR123', 123.45);

        expect(client.balance).toBe('123.45');
        expect(client.balance_loginid).toBe('CR123');
        expect(screen.getByTestId('probe-balance')).toHaveTextContent('123.45');
    });

    it('does not show another account balance after switching accounts', async () => {
        renderBalance();

        await authorize('CR123', accounts);
        await sendBalance('CR123', 123.45);
        expect(screen.getByTestId('probe-balance')).toHaveTextContent('123.45');

        // Mirrors ClientStore.regenerateWebSocket(), which clears the live
        // balance while the new account is being authorized.
        act(() => {
            client.setBalance('0');
            client.balance_loginid = '';
        });
        await authorize('CR456', accounts);

        expect(screen.getByTestId('probe-balance')).toHaveTextContent('50.00');
        expect(screen.getByTestId('probe-currency')).toHaveTextContent('EUR');

        // A late response from the previous account must not leak through.
        await sendBalance('CR123', 999);
        expect(screen.getByTestId('probe-balance')).toHaveTextContent('50.00');

        await sendBalance('CR456', 55.5, 'EUR');
        expect(client.balance_loginid).toBe('CR456');
        expect(screen.getByTestId('probe-balance')).toHaveTextContent('55.50');
    });

    it('treats zero as a real balance and keeps the account currency', async () => {
        const zeroAccounts: TAccount[] = [
            { loginid: 'CR789', currency: 'EUR', balance: 0, is_virtual: 0 },
        ];
        renderBalance();

        await authorize('CR789', zeroAccounts);
        await sendBalance('CR789', 0, 'EUR');

        expect(client.balance_loginid).toBe('CR789');
        expect(screen.getByTestId('probe-balance')).toHaveTextContent('0.00');
        expect(screen.getByTestId('probe-currency')).toHaveTextContent('EUR');
    });
});
