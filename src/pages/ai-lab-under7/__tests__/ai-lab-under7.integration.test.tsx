import { act, fireEvent, render, waitFor } from '@testing-library/react';
import {
    account_list$,
    authData$,
    isAuthorized$,
    setAuthData,
} from '@/external/bot-skeleton/services/api/observables/connection-status-stream';
import { Under7Feed } from '../../../ai-lab/under7/under7-feed';
import { under7DemoAccountVerification } from '../../../ai-lab/under7/under7-demo-account-verification';
import { DerivWSAccountsService } from '@/services/derivws-accounts.service';
import { getAuthInfo } from '@/external/deriv-core/auth/storage';
import AiLabUnder7 from '../ai-lab-under7';

jest.mock('@/services/derivws-accounts.service', () => ({
    DerivWSAccountsService: {
        fetchFreshAccountsForUnder7: jest.fn(),
    },
}));

jest.mock('@/external/deriv-core/auth/storage', () => ({
    getAuthInfo: jest.fn(),
}));

jest.mock('../../../ai-lab/under7/under7-panel', () => ({
    Under7Panel: () => <div data-testid='under7-panel' />,
}));

jest.mock('../../../external/bot-skeleton/services/api/api-base', () => ({
    api_base: { api: null },
}));

type ScannerMock = {
    markMarketStale: jest.Mock;
    markAllMarketsStale: jest.Mock;
    setTriggerRecordStore: jest.Mock;
    subscribe: jest.Mock;
    getState: jest.Mock;
    initializeGeneration: jest.Mock;
    resetForGeneration: jest.Mock;
    resetMarket: jest.Mock;
    applyMarketMetadata: jest.Mock;
    feedHistory: jest.Mock;
    feedTick: jest.Mock;
    flushLifecycleAudit: jest.Mock;
    closeLifecycleAudit: jest.Mock;
};

const scanners: ScannerMock[] = [];
const scannerUnsubscribes: jest.Mock[] = [];
const recordStores: Array<{ flush: jest.Mock; close: jest.Mock }> = [];

jest.mock('../../../ai-lab/under7/under7-scanner', () => ({
    Under7ShadowScanner: jest.fn().mockImplementation(() => {
        const unsubscribe = jest.fn();
        const scanner: ScannerMock = {
            markMarketStale: jest.fn(),
            markAllMarketsStale: jest.fn(),
            setTriggerRecordStore: jest.fn(),
            subscribe: jest.fn(() => unsubscribe),
            getState: jest.fn(() => ({
                focusMarket: '1HZ75V',
                generation: 0,
                markets: [],
                focus: null,
            })),
            initializeGeneration: jest.fn(),
            resetForGeneration: jest.fn(async () => ({ durable: true })),
            resetMarket: jest.fn(async () => ({ durable: true })),
            applyMarketMetadata: jest.fn(),
            feedHistory: jest.fn(),
            feedTick: jest.fn(() => ({ accepted: false, rejected: false })),
            flushLifecycleAudit: jest.fn(async () => undefined),
            closeLifecycleAudit: jest.fn(async () => undefined),
        };

        scanners.push(scanner);
        scannerUnsubscribes.push(unsubscribe);
        return scanner;
    }),
}));

jest.mock('../../../ai-lab/under7/under7-record-adapter', () => ({
    createUnder7PersistedTriggerRecordStore: jest.fn(() => {
        const store = {
            subscribePersistenceDiagnostics: jest.fn(() => jest.fn()),
            getPersistenceDiagnostics: jest.fn(() => ({
                initialization: 'IDLE',
                initializationError: null,
                closed: false,
                enqueued: 0,
                pending: 0,
                persisted: 0,
                duplicates: 0,
                conflicts: 0,
                failed: 0,
                lastObserve: null,
                lastError: null,
                migration: null,
                migrationError: null,
            })),
            flush: jest.fn(),
            close: jest.fn(),
        };
        recordStores.push(store);
        return store;
    }),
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

const prepareSession = () => {
    localStorage.setItem('active_loginid', 'VRTC123');
    (getAuthInfo as jest.Mock).mockReturnValue(authInfo());
    authData$.next({ loginid: 'VRTC123', balance: 1000, currency: 'USD', is_virtual: 1 });
    account_list$.next([]);
    isAuthorized$.next(true);
};

const mockAccounts = (accounts: unknown[]) => {
    (DerivWSAccountsService.fetchFreshAccountsForUnder7 as jest.Mock).mockResolvedValue(accounts);
};

const activateDemo = (page: ReturnType<typeof render>) =>
    fireEvent.click(page.getByRole('button', { name: /connect deriv demo/i }));

describe('AiLabUnder7 page integration', () => {
    let feedStart: jest.SpyInstance;
    let feedStop: jest.SpyInstance;
    let feedDispose: jest.SpyInstance;

    beforeEach(() => {
        jest.clearAllMocks();
        scanners.length = 0;
        scannerUnsubscribes.length = 0;
        recordStores.length = 0;
        localStorage.clear();
        prepareSession();
        mockAccounts([demoAccount]);
        feedStart = jest.spyOn(Under7Feed.prototype, 'start');
        feedStop = jest.spyOn(Under7Feed.prototype, 'stop');
        feedDispose = jest.spyOn(Under7Feed.prototype, 'dispose');
        under7DemoAccountVerification.resetForPageUnmount();
    });

    afterEach(() => {
        act(() => {
            under7DemoAccountVerification.resetForPageUnmount();
            isAuthorized$.next(false);
            authData$.next(null);
            account_list$.next([]);
        });
        jest.restoreAllMocks();
    });

    it('mounts without connecting, then explicit activation verifies fresh metadata and starts observation', async () => {
        const page = render(<AiLabUnder7 />);

        expect(under7DemoAccountVerification.getResult()).toBeNull();
        expect(feedStart).not.toHaveBeenCalled();
        expect(DerivWSAccountsService.fetchFreshAccountsForUnder7).not.toHaveBeenCalled();

        activateDemo(page);
        await waitFor(() => expect(feedStart).toHaveBeenCalledTimes(1));
        expect(under7DemoAccountVerification.getResult()).toMatchObject({
            status: 'VERIFIED_DEMO',
            loginid: 'VRTC123',
        });
        expect(
            (DerivWSAccountsService.fetchFreshAccountsForUnder7 as jest.Mock),
        ).toHaveBeenCalledWith('token-a', expect.any(AbortSignal));

        page.unmount();
        expect(feedStop).toHaveBeenCalledTimes(1);
        expect(feedDispose).toHaveBeenCalledTimes(1);
        expect(under7DemoAccountVerification.getResult()).toBeNull();
    });

    it('unmount invalidates verification and remount requires a new fresh verification', async () => {
        const first = render(<AiLabUnder7 />);
        activateDemo(first);
        await waitFor(() => expect(feedStart).toHaveBeenCalledTimes(1));

        first.unmount();
        expect(under7DemoAccountVerification.getResult()).toBeNull();
        expect(feedStop).toHaveBeenCalledTimes(1);

        const callsBeforeRemount = (
            DerivWSAccountsService.fetchFreshAccountsForUnder7 as jest.Mock
        ).mock.calls.length;
        const second = render(<AiLabUnder7 />);
        activateDemo(second);

        expect(feedStart).toHaveBeenCalledTimes(1);
        await waitFor(() => expect(feedStart).toHaveBeenCalledTimes(2));
        expect(
            (DerivWSAccountsService.fetchFreshAccountsForUnder7 as jest.Mock).mock
                .calls.length,
        ).toBeGreaterThan(callsBeforeRemount);

        second.unmount();
    });

    it('cannot reuse the previous mount verification or a late response to start the new feed', async () => {
        let resolveOld!: (accounts: typeof demoAccount[]) => void;
        let resolveNew!: (accounts: typeof demoAccount[]) => void;
        (DerivWSAccountsService.fetchFreshAccountsForUnder7 as jest.Mock)
            .mockReturnValueOnce(
                new Promise(resolve => {
                    resolveOld = resolve;
                }),
            )
            .mockReturnValueOnce(
                new Promise(resolve => {
                    resolveNew = resolve;
                }),
            );

        const first = render(<AiLabUnder7 />);
        activateDemo(first);
        await waitFor(() =>
            expect(
                DerivWSAccountsService.fetchFreshAccountsForUnder7,
            ).toHaveBeenCalledTimes(1),
        );
        first.unmount();

        const second = render(<AiLabUnder7 />);
        activateDemo(second);
        await waitFor(() =>
            expect(
                DerivWSAccountsService.fetchFreshAccountsForUnder7,
            ).toHaveBeenCalledTimes(2),
        );

        await act(async () => {
            resolveOld([demoAccount]);
            await Promise.resolve();
        });

        expect(feedStart).not.toHaveBeenCalled();
        expect(under7DemoAccountVerification.getResult()).toBeNull();

        await act(async () => {
            resolveNew([demoAccount]);
            await Promise.resolve();
        });

        await waitFor(() => expect(feedStart).toHaveBeenCalledTimes(1));
        second.unmount();
    });

    it('does not restore verification from a late response after unmount', async () => {
        let resolveRequest!: (accounts: typeof demoAccount[]) => void;
        (DerivWSAccountsService.fetchFreshAccountsForUnder7 as jest.Mock).mockReturnValue(
            new Promise(resolve => {
                resolveRequest = resolve;
            }),
        );
        const page = render(<AiLabUnder7 />);
        activateDemo(page);
        page.unmount();

        await act(async () => {
            resolveRequest([demoAccount]);
            await Promise.resolve();
        });

        expect(feedStart).not.toHaveBeenCalled();
        expect(under7DemoAccountVerification.getResult()).toBeNull();
    });

    it('does not start the actual feed for a real account', async () => {
        mockAccounts([
            { ...demoAccount, account_type: 'real', is_virtual: 0 },
        ]);
        const page = render(<AiLabUnder7 />);
        activateDemo(page);

        await waitFor(() =>
            expect(under7DemoAccountVerification.getResult()?.status).toBe(
                'REAL_ACCOUNT',
            ),
        );
        expect(feedStart).not.toHaveBeenCalled();
        page.unmount();
    });

    it('stops on account metadata change and requires explicit fresh reverification', async () => {
        const page = render(<AiLabUnder7 />);
        activateDemo(page);
        await waitFor(() => expect(feedStart).toHaveBeenCalledTimes(1));

        mockAccounts([
            { ...demoAccount, account_type: 'real', is_virtual: 0 },
        ]);
        act(() => {
            setAuthData({
                loginid: 'VRTC123',
                balance: 1000,
                currency: 'USD',
                is_virtual: 1,
            });
        });

        expect(feedStop).toHaveBeenCalled();
        expect(under7DemoAccountVerification.getResult()?.status).toBe('STALE_RESPONSE');
        expect(
            (DerivWSAccountsService.fetchFreshAccountsForUnder7 as jest.Mock).mock.calls,
        ).toHaveLength(1);
        activateDemo(page);
        await waitFor(() =>
            expect(under7DemoAccountVerification.getResult()?.status).toBe(
                'REAL_ACCOUNT',
            ),
        );
        expect(feedStart).toHaveBeenCalledTimes(1);
        page.unmount();
    });

    it('stops the actual mounted feed synchronously for stale verification', async () => {
        const page = render(<AiLabUnder7 />);
        activateDemo(page);
        await waitFor(() => expect(feedStart).toHaveBeenCalledTimes(1));

        act(() => {
            under7DemoAccountVerification.invalidate('TEST_INVALIDATION');
        });

        expect(feedStop).toHaveBeenCalled();
        expect(under7DemoAccountVerification.getResult()).toMatchObject({
            status: 'STALE_RESPONSE',
            reason: 'TEST_INVALIDATION',
        });
        page.unmount();
    });

    it('stops the mounted feed when an active verification expires', async () => {
        jest.useFakeTimers();
        (getAuthInfo as jest.Mock).mockReturnValue({
            ...authInfo(),
            expires_at: Math.floor(Date.now() / 1000) + 1,
        });
        const page = render(<AiLabUnder7 />);
        activateDemo(page);
        await act(async () => {
            await Promise.resolve();
            await Promise.resolve();
        });
        expect(feedStart).toHaveBeenCalledTimes(1);

        await act(async () => {
            jest.advanceTimersByTime(1001);
        });
        expect(feedStop).toHaveBeenCalled();
        expect(under7DemoAccountVerification.getResult()).toMatchObject({
            status: 'STALE_RESPONSE',
            reason: 'VERIFICATION_EXPIRED',
        });
        page.unmount();
        jest.useRealTimers();
    });

    it('waits for the previous feed cleanup before starting a new feed', async () => {
        const first = render(<AiLabUnder7 />);
        activateDemo(first);
        await waitFor(() => expect(feedStart).toHaveBeenCalledTimes(1));
        expect(recordStores).toHaveLength(1);

        let resolveFlush!: () => void;
        recordStores[0].flush.mockImplementation(
            () =>
                new Promise<void>(resolve => {
                    resolveFlush = resolve;
                }),
        );

        first.unmount();
        expect(feedDispose).toHaveBeenCalledTimes(1);

        const second = render(<AiLabUnder7 />);
        activateDemo(second);
        await act(async () => {
            await Promise.resolve();
            await Promise.resolve();
        });

        expect(feedStart).toHaveBeenCalledTimes(1);
        expect(recordStores).toHaveLength(1);

        await act(async () => {
            resolveFlush();
            await Promise.resolve();
        });

        await waitFor(() => expect(feedStart).toHaveBeenCalledTimes(2));
        expect(recordStores).toHaveLength(2);
        second.unmount();
    });

    it('does not leak page listeners or feed subscriptions across repeated mounts', async () => {
        const addSpy = jest.spyOn(window, 'addEventListener');
        const removeSpy = jest.spyOn(window, 'removeEventListener');

        for (let index = 0; index < 4; index += 1) {
            const page = render(<AiLabUnder7 />);
            activateDemo(page);
            await waitFor(() => expect(feedStart).toHaveBeenCalledTimes(index + 1));
            page.unmount();
        }

        const storageAdds = addSpy.mock.calls.filter(([event]) => event === 'storage').length;
        const storageRemoves = removeSpy.mock.calls.filter(([event]) => event === 'storage').length;
        expect(storageRemoves).toBe(storageAdds);
        expect(feedStop).toHaveBeenCalledTimes(4);
        expect(feedDispose).toHaveBeenCalledTimes(4);
        expect(scanners).toHaveLength(4);
        expect(scannerUnsubscribes).toHaveLength(4);
        scannerUnsubscribes.forEach(unsubscribe => {
            expect(unsubscribe).toHaveBeenCalledTimes(1);
        });
    });
});
