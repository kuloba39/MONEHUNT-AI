import { account_list$, authData$, isAuthorized$ } from '@/external/bot-skeleton/services/api/observables/connection-status-stream';
import { DerivWSAccountsService } from '@/services/derivws-accounts.service';
import { getAuthInfo } from '../../../external/deriv-core/auth/storage';
import {
    Under7DemoAccountVerificationService,
} from '../under7-demo-account-verification';
import { publishUnder7AuthorizationEvent } from '../../../services/under7-authorization-events';

jest.mock('../../../external/deriv-core/auth/storage', () => ({
    getAuthInfo: jest.fn(),
}));

jest.mock('@/services/derivws-accounts.service', () => ({
    DerivWSAccountsService: {
        fetchFreshAccountsForUnder7: jest.fn(),
    },
}));

const mockedGetAuthInfo = jest.mocked(getAuthInfo);
const mockedFreshAccounts = jest.mocked(
    DerivWSAccountsService.fetchFreshAccountsForUnder7,
);

const demoAccount = {
    account_id: 'VRTC123',
    balance: '1000',
    currency: 'USD',
    group: 'demo',
    status: 'active',
    account_type: 'demo' as const,
    is_virtual: 1 as const,
};

const realAccount = { ...demoAccount, account_type: 'real' as const, is_virtual: 0 as const };

const services: Under7DemoAccountVerificationService[] = [];

const setSession = (overrides: Partial<ReturnType<typeof getAuthInfo>> = {}) => {
    mockedGetAuthInfo.mockReturnValue({
        access_token: 'token-a',
        token_type: 'Bearer',
        expires_in: 3600,
        expires_at: Math.floor(Date.now() / 1000) + 3600,
        scope: 'trade',
        refresh_token: 'refresh',
        ...overrides,
    });
    localStorage.setItem('active_loginid', 'VRTC123');
    authData$.next({
        loginid: 'VRTC123',
        balance: 1000,
        currency: 'USD',
        is_virtual: 1,
    });
    account_list$.next([]);
    isAuthorized$.next(true);
};

describe('Under7DemoAccountVerificationService', () => {
    beforeEach(() => {
        jest.clearAllMocks();
        localStorage.clear();
        mockedFreshAccounts.mockResolvedValue([demoAccount]);
        setSession();
    });

    afterEach(() => {
        services.splice(0).forEach(service => service.dispose());
    });

    const createService = () => {
        const service = new Under7DemoAccountVerificationService();
        services.push(service);
        return service;
    };

    it('accepts one active direct demo account', async () => {
        const service = createService();

        await expect(service.verify()).resolves.toMatchObject({
            status: 'VERIFIED_DEMO',
            loginid: 'VRTC123',
        });
        expect(mockedFreshAccounts).toHaveBeenCalledWith(
            'token-a',
            expect.any(AbortSignal),
        );
    });

    it.each([
        ['real account', [realAccount], 'REAL_ACCOUNT'],
        ['missing authoritative virtual flag', [{ ...demoAccount, is_virtual: undefined }], 'REAL_ACCOUNT'],
        ['inactive account', [{ ...demoAccount, status: 'inactive' }], 'MISSING_METADATA'],
        ['duplicate account', [demoAccount, demoAccount], 'DUPLICATE_ACCOUNT'],
        ['missing account', [], 'MISSING_METADATA'],
    ])('returns the fail-closed status for %s', async (_label, accounts, status) => {
        mockedFreshAccounts.mockResolvedValue(accounts as any);
        const service = createService();

        await expect(service.verify()).resolves.toMatchObject({ status });
    });

    it('rejects missing and expired authorization without requesting accounts', async () => {
        const service = createService();
        isAuthorized$.next(false);

        await expect(service.verify()).resolves.toMatchObject({
            status: 'WRONG_SESSION',
        });
        expect(mockedFreshAccounts).not.toHaveBeenCalled();

        isAuthorized$.next(true);
        mockedGetAuthInfo.mockReturnValue(null);
        await expect(service.verify()).resolves.toMatchObject({
            status: 'WRONG_SESSION',
        });
    });

    it('rejects a session change while the fresh request is pending', async () => {
        let resolveRequest!: (accounts: typeof demoAccount[]) => void;
        mockedFreshAccounts.mockReturnValue(
            new Promise(resolve => {
                resolveRequest = resolve;
            }),
        );
        const service = createService();
        const pending = service.verify();

        authData$.next({
            loginid: 'VRTC999',
            balance: 0,
            currency: 'USD',
            is_virtual: 1,
        });
        resolveRequest([demoAccount]);

        await expect(pending).resolves.toMatchObject({
            status: 'STALE_RESPONSE',
        });
    });

    it.each([
        ['authenticated account', () => authData$.next({
            loginid: 'VRTC999',
            balance: 0,
            currency: 'USD',
            is_virtual: 1,
        })],
        ['selected account', () => localStorage.setItem('active_loginid', 'VRTC999')],
        ['access token', () => mockedGetAuthInfo.mockReturnValue({
            access_token: 'token-b',
            token_type: 'Bearer',
            expires_in: 3600,
            expires_at: Math.floor(Date.now() / 1000) + 3600,
            scope: 'trade',
            refresh_token: 'refresh',
        })],
    ])('rejects a %s change during the request', async (_label, change) => {
        let resolveRequest!: (accounts: typeof demoAccount[]) => void;
        mockedFreshAccounts.mockReturnValue(new Promise(resolve => {
            resolveRequest = resolve;
        }));
        const service = createService();
        const pending = service.verify();

        change();
        resolveRequest([demoAccount]);

        await expect(pending).resolves.toMatchObject({
            status: 'STALE_RESPONSE',
        });
    });

    it('does not accept an old request after a newer verification', async () => {
        let resolveOld!: (accounts: typeof demoAccount[]) => void;
        mockedFreshAccounts
            .mockReturnValueOnce(new Promise(resolve => {
                resolveOld = resolve;
            }))
            .mockResolvedValueOnce([demoAccount]);
        const service = createService();

        const oldRequest = service.verify();
        const newRequest = service.verify();

        await expect(newRequest).resolves.toMatchObject({
            status: 'VERIFIED_DEMO',
        });
        resolveOld([demoAccount]);
        await expect(oldRequest).resolves.toMatchObject({
            status: 'STALE_RESPONSE',
        });
        expect(service.getResult()?.status).toBe('VERIFIED_DEMO');
    });

    it('clears verification and aborts an in-flight request on page reset', async () => {
        let resolveRequest!: (accounts: typeof demoAccount[]) => void;
        let requestSignal!: AbortSignal;
        mockedFreshAccounts.mockImplementation((_token, signal) => {
            requestSignal = signal!;
            return new Promise(resolve => {
                resolveRequest = resolve;
            });
        });
        const service = createService();
        const pending = service.verify();

        service.resetForPageUnmount();
        expect(requestSignal.aborted).toBe(true);
        expect(service.getResult()).toBeNull();

        resolveRequest([demoAccount]);
        await pending;
        expect(service.getResult()).toBeNull();
    });

    it.each([
        Infinity,
        -Infinity,
        NaN,
        0,
        -1,
        Math.floor(Date.now() / 1000) - 1,
        Math.floor(Date.now() / 1000) + 0.5,
    ])('rejects invalid expiry %s', async expiresAt => {
        mockedGetAuthInfo.mockReturnValue({
            access_token: 'token-a',
            token_type: 'Bearer',
            expires_in: 3600,
            expires_at: expiresAt,
            scope: 'trade',
            refresh_token: 'refresh',
        });
        const service = createService();

        await expect(service.verify()).resolves.toMatchObject({
            status: 'WRONG_SESSION',
        });
        expect(mockedFreshAccounts).not.toHaveBeenCalled();
    });

    it('accepts a finite future integer expiry', async () => {
        mockedGetAuthInfo.mockReturnValue({
            access_token: 'token-a',
            token_type: 'Bearer',
            expires_in: 3600,
            expires_at: Math.floor(Date.now() / 1000) + 3600,
            scope: 'trade',
            refresh_token: 'refresh',
        });
        const service = createService();

        await expect(service.verify()).resolves.toMatchObject({
            status: 'VERIFIED_DEMO',
        });
    });

    it('invalidates evidence on explicit reconnect or logout invalidation', async () => {
        const service = createService();
        await service.verify();
        expect(service.getResult()?.status).toBe('VERIFIED_DEMO');

        service.invalidate('RECONNECT');
        expect(service.getResult()).toMatchObject({
            status: 'STALE_RESPONSE',
            reason: 'RECONNECT',
        });
        isAuthorized$.next(false);
        expect(service.getResult()?.status).toBe('STALE_RESPONSE');
    });

    it.each([
        'AUTH_SESSION_REPLACED',
        'AUTH_SESSION_CLEARED',
        'AUTHORIZATION_REVOKED',
        'AUTHENTICATED_IDENTITY_CHANGED',
        'ACCOUNT_LIST_REPLACED',
        'SELECTED_ACCOUNT_CHANGED',
        'LOGOUT',
        'INVALID_TOKEN',
    ] as const)('invalidates synchronously on %s', async event => {
        const service = createService();
        await service.verify();
        expect(service.getResult()?.status).toBe('VERIFIED_DEMO');

        publishUnder7AuthorizationEvent(event);

        expect(service.getResult()?.status).toBe('STALE_RESPONSE');
    });

    it('invalidates verified evidence when the authorization expiry is reached', async () => {
        jest.useFakeTimers();
        mockedGetAuthInfo.mockReturnValue({
            access_token: 'token-a',
            token_type: 'Bearer',
            expires_in: 1,
            expires_at: Math.floor(Date.now() / 1000) + 1,
            scope: 'trade',
            refresh_token: 'refresh',
        });
        const service = createService();

        await service.verify();
        jest.advanceTimersByTime(1001);

        expect(service.getResult()?.status).toBe('STALE_RESPONSE');
        expect(service.getResult()?.reason).toBe('VERIFICATION_EXPIRED');
        jest.useRealTimers();
    });
});
