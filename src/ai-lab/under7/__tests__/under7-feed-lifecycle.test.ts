import {
    connectionStatus$,
    CONNECTION_STATUS,
} from '../../../external/bot-skeleton/services/api/observables/connection-status-stream';
import { api_base } from '../../../external/bot-skeleton/services/api/api-base';
import { Under7Feed } from '../under7-feed';
import { createUnder7PersistedTriggerRecordStore } from '../under7-record-adapter';

jest.mock('../../../external/bot-skeleton/services/api/api-base', () => ({
    api_base: { api: null },
}));

jest.mock('../under7-scanner', () => ({
    Under7ShadowScanner: jest.fn().mockImplementation(() => {
        const scanner = {
            markMarketStale: jest.fn(),
            markAllMarketsStale: jest.fn(),
            setTriggerRecordStore: jest.fn(),
            subscribe: jest.fn(() => jest.fn()),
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
            feedTick: jest.fn(() => ({ accepted: true, rejected: false })),
            flushLifecycleAudit: jest.fn(async () => undefined),
            closeLifecycleAudit: jest.fn(async () => undefined),
        };

        const globalStore = globalThis as typeof globalThis & {
            __under7FeedScanners?: typeof scanner[];
        };
        globalStore.__under7FeedScanners =
            globalStore.__under7FeedScanners ?? [];
        globalStore.__under7FeedScanners.push(scanner);
        return scanner;
    }),
}));

jest.mock('../under7-record-adapter', () => ({
    createUnder7PersistedTriggerRecordStore: jest.fn(() => ({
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
    })),
}));

type SendPayload = {
    req_id?: number;
    active_symbols?: string;
    ticks_history?: string;
    symbol?: string;
    contracts_for?: string;
    forget?: string;
};

type FakeApi = {
    connection: {
        readyState: number;
        addEventListener: jest.Mock;
        removeEventListener: jest.Mock;
    };
    send: jest.Mock;
    onMessage: jest.Mock;
    emit: (event: string) => void;
    emitMessage: (message: unknown) => void;
};

const MARKET = '1HZ75V';

const scanners = () => {
    const store = globalThis as typeof globalThis & {
        __under7FeedScanners?: any[];
    };
    return store.__under7FeedScanners ?? [];
};

const latestScanner = () => scanners()[scanners().length - 1];

const mockedCreateRecordStore =
    createUnder7PersistedTriggerRecordStore as unknown as jest.Mock;

const recordStores = () =>
    mockedCreateRecordStore.mock.results.map(
        result =>
            result.value as {
                flush: jest.Mock;
                close: jest.Mock;
            },
    );

const createApi = (): FakeApi => {
    const listeners = new Map<string, Set<() => void>>();
    let messageHandler: ((message: unknown) => void) | null = null;

    const api: FakeApi = {
        connection: {
            readyState: 1,
            addEventListener: jest.fn((event, handler) => {
                const current = listeners.get(event) ?? new Set();
                current.add(handler);
                listeners.set(event, current);
            }),
            removeEventListener: jest.fn((event, handler) => {
                listeners.get(event)?.delete(handler);
            }),
        },
        send: jest.fn(),
        onMessage: jest.fn(() => ({
            subscribe: jest.fn(handler => {
                messageHandler = handler;
                const unsubscribe = jest.fn(() => {
                    if (messageHandler === handler) messageHandler = null;
                });
                return { unsubscribe };
            }),
        })),
        emit: event => {
            listeners.get(event)?.forEach(handler => handler());
        },
        emitMessage: message => messageHandler?.(message),
    };

    return api;
};

const sent = (api: FakeApi): SendPayload[] =>
    api.send.mock.calls.map(call => call[0] as SendPayload);

const findRequest = (
    api: FakeApi,
    predicate: (payload: SendPayload) => boolean,
): SendPayload => {
    const payload = sent(api).find(predicate);
    if (!payload || typeof payload.req_id !== 'number') {
        throw new Error('Expected feed request was not sent.');
    }
    return payload;
};

const emitActiveSymbols = (api: FakeApi) => {
    const request = findRequest(api, payload => payload.active_symbols === 'full');
    api.emitMessage({
        data: {
            req_id: request.req_id,
            active_symbols: [
                {
                    symbol: MARKET,
                    pip: '0.01',
                    exchange_is_open: 1,
                    is_trading_suspended: 0,
                    display_name: 'Volatility 75 (1s)',
                    market: 'synthetic_index',
                },
            ],
        },
    });
};

const emitHistory = (
    api: FakeApi,
    subscriptionId = 'sub-owned',
) => {
    const request = findRequest(
        api,
        payload => payload.ticks_history === MARKET,
    );
    api.emitMessage({
        data: {
            req_id: request.req_id,
            history: {
                times: [1, 2],
                prices: ['1', '2'],
            },
            subscription: { id: subscriptionId },
        },
    });
};

const emitTick = (
    api: FakeApi,
    epoch: number,
    subscriptionId = 'sub-owned',
) => {
    api.emitMessage({
        msg_type: 'tick',
        tick: {
            symbol: MARKET,
            epoch,
            quote: String(epoch),
        },
        subscription: { id: subscriptionId },
    });
};

const startFeed = async (
    options: {
        isVerificationValid?: () => boolean;
        onError?: (message: string, market?: string) => void;
    } = {},
) => {
    const api = createApi();
    (api_base as any).api = api;
    const feed = new Under7Feed({
        freshnessTimeoutMs: {},
        ...options,
    });
    await feed.start();
    return { api, feed };
};

describe('Under7Feed public asynchronous lifecycle', () => {
    beforeEach(() => {
        (api_base as any).api = null;
        (globalThis as any).__under7FeedScanners = [];
        mockedCreateRecordStore.mockClear();
        jest.useRealTimers();
    });

    afterEach(() => {
        jest.useRealTimers();
    });

    it('keeps every supported market stale when freshness timeouts are unapproved', async () => {
        const feed = new Under7Feed({ freshnessTimeoutMs: {} });
        const scanner = latestScanner();

        expect(scanner.markMarketStale.mock.calls).toEqual(
            expect.arrayContaining([
                ['1HZ10V', 'INVALID_FRESHNESS_CONFIGURATION'],
                ['1HZ15V', 'INVALID_FRESHNESS_CONFIGURATION'],
                ['1HZ25V', 'INVALID_FRESHNESS_CONFIGURATION'],
                ['1HZ30V', 'INVALID_FRESHNESS_CONFIGURATION'],
                ['1HZ50V', 'INVALID_FRESHNESS_CONFIGURATION'],
                ['1HZ75V', 'INVALID_FRESHNESS_CONFIGURATION'],
                ['1HZ90V', 'INVALID_FRESHNESS_CONFIGURATION'],
                ['1HZ100V', 'INVALID_FRESHNESS_CONFIGURATION'],
                ['R_10', 'INVALID_FRESHNESS_CONFIGURATION'],
                ['R_25', 'INVALID_FRESHNESS_CONFIGURATION'],
                ['R_50', 'INVALID_FRESHNESS_CONFIGURATION'],
                ['R_75', 'INVALID_FRESHNESS_CONFIGURATION'],
                ['R_100', 'INVALID_FRESHNESS_CONFIGURATION'],
            ]),
        );
        expect(scanner.markMarketStale).toHaveBeenCalledTimes(13);
        expect(api_base.api).toBeNull();

        await feed.dispose();
    });

    it('processes owned live ticks but rejects a queued tick after verification invalidation', async () => {
        let verificationValid = true;
        const { api, feed } = await startFeed({
            isVerificationValid: () => verificationValid,
        });
        const scanner = latestScanner();

        emitActiveSymbols(api);
        emitHistory(api);
        emitTick(api, 3);
        expect(scanner.feedTick).toHaveBeenCalledTimes(1);

        verificationValid = false;
        emitTick(api, 4);
        expect(scanner.feedTick).toHaveBeenCalledTimes(1);

        feed.stop();
        await feed.dispose();
    });

    it('rejects a late history response after verification invalidation', async () => {
        let verificationValid = true;
        const { api, feed } = await startFeed({
            isVerificationValid: () => verificationValid,
        });
        const scanner = latestScanner();

        emitActiveSymbols(api);
        verificationValid = false;
        emitHistory(api);

        expect(scanner.feedHistory).not.toHaveBeenCalled();
        expect(scanner.feedTick).not.toHaveBeenCalled();

        feed.stop();
        await feed.dispose();
    });

    it('rejects a late metadata response after verification invalidation', async () => {
        let verificationValid = true;
        const { api, feed } = await startFeed({
            isVerificationValid: () => verificationValid,
        });
        const scanner = latestScanner();

        verificationValid = false;
        emitActiveSymbols(api);

        expect(scanner.applyMarketMetadata).not.toHaveBeenCalled();

        feed.stop();
        await feed.dispose();
    });

    it('stops processing ticks when the active verification expires', async () => {
        jest.useFakeTimers();
        jest.setSystemTime(new Date('2026-01-01T00:00:00.000Z'));
        const expiresAt = Math.floor(Date.now() / 1000) + 1;

        const { api, feed } = await startFeed({
            isVerificationValid: () =>
                Math.floor(Date.now() / 1000) < expiresAt,
        });
        const scanner = latestScanner();

        emitActiveSymbols(api);
        emitHistory(api);
        emitTick(api, 1);
        expect(scanner.feedTick).toHaveBeenCalledTimes(1);

        jest.setSystemTime(new Date('2026-01-01T00:00:02.000Z'));
        emitTick(api, 2);
        expect(scanner.feedTick).toHaveBeenCalledTimes(1);

        feed.stop();
        await feed.dispose();
    });

    it('invalidates the previous evidence generation on reconnect', async () => {
        const firstApi = createApi();
        (api_base as any).api = firstApi;
        const feed = new Under7Feed({ freshnessTimeoutMs: {} });
        await feed.start();
        const scanner = latestScanner();

        emitActiveSymbols(firstApi);
        emitHistory(firstApi);
        emitTick(firstApi, 1);
        expect(scanner.feedTick).toHaveBeenCalledTimes(1);

        const secondApi = createApi();
        (api_base as any).api = secondApi;
        connectionStatus$.next(CONNECTION_STATUS.OPENED);
        await Promise.resolve();
        await Promise.resolve();

        expect(scanner.resetForGeneration).toHaveBeenCalled();
        emitTick(firstApi, 2);
        expect(scanner.feedTick).toHaveBeenCalledTimes(1);
        expect(firstApi.connection.removeEventListener).toHaveBeenCalled();

        feed.stop();
        await feed.dispose();
    });

    it('waits for durable handover invalidation before sending requests on a late API open', async () => {
        const { feed } = await startFeed();
        const scanner = latestScanner();
        let resolveReset!: (value: {
            durable: boolean;
            error?: string;
        }) => void;
        scanner.resetForGeneration.mockImplementation(
            () =>
                new Promise(resolve => {
                    resolveReset = resolve;
                }),
        );

        const secondApi = createApi();
        secondApi.connection.readyState = 0;
        (api_base as any).api = secondApi;
        connectionStatus$.next(CONNECTION_STATUS.OPENED);
        await Promise.resolve();

        expect(secondApi.send).not.toHaveBeenCalled();

        secondApi.connection.readyState = 1;
        secondApi.emit('open');
        await Promise.resolve();
        expect(secondApi.send).not.toHaveBeenCalled();

        resolveReset({
            durable: false,
            error: 'generation invalidation unavailable',
        });
        await Promise.resolve();
        await Promise.resolve();

        expect(secondApi.send).not.toHaveBeenCalled();

        feed.stop();
        await feed.dispose();
    });

    it('forgets only subscriptions owned by the feed', async () => {
        const { api, feed } = await startFeed();
        const scanner = latestScanner();

        emitActiveSymbols(api);
        emitHistory(api, 'sub-owned');
        emitTick(api, 1, 'sub-foreign');
        expect(scanner.feedTick).not.toHaveBeenCalled();
        expect(feed.getDiagnostics().ignoreReasons.FOREIGN_SUBSCRIPTION).toBe(1);

        feed.stop();
        await feed.dispose();

        const forgotten = sent(api)
            .filter(payload => payload.forget)
            .map(payload => payload.forget);
        expect(forgotten).toContain('sub-owned');
        expect(forgotten).not.toContain('sub-foreign');
    });

    it('does not process queued messages or late history after stop/dispose', async () => {
        const { api, feed } = await startFeed();
        const scanner = latestScanner();

        feed.stop();
        await feed.dispose();

        emitTick(api, 1);
        emitHistory(api);

        expect(scanner.feedTick).not.toHaveBeenCalled();
        expect(scanner.feedHistory).not.toHaveBeenCalled();
    });

    it('does not send or report generation errors when stop completes during an API-handover reset', async () => {
        const onError = jest.fn();
        const { feed } = await startFeed({ onError });
        const scanner = latestScanner();
        let resolveReset!: (value: {
            durable: boolean;
            error?: string;
        }) => void;
        scanner.resetForGeneration.mockImplementation(
            () =>
                new Promise(resolve => {
                    resolveReset = resolve;
                }),
        );

        const secondApi = createApi();
        (api_base as any).api = secondApi;
        connectionStatus$.next(CONNECTION_STATUS.OPENED);

        feed.stop();
        resolveReset({ durable: false, error: 'late reset' });
        await feed.dispose();

        expect(secondApi.send).not.toHaveBeenCalled();
        expect(onError).not.toHaveBeenCalled();
    });

    it('does not resume a reconnect reset after dispose', async () => {
        const { api, feed } = await startFeed();
        const scanner = latestScanner();
        let resolveReset!: (value: { durable: boolean }) => void;
        scanner.resetForGeneration.mockImplementation(
            () =>
                new Promise(resolve => {
                    resolveReset = resolve;
                }),
        );

        api.emit('close');
        api.emit('open');
        const sendsBefore = api.send.mock.calls.length;
        const subscriptionsBefore = api.onMessage.mock.calls.length;

        const disposal = feed.dispose();
        resolveReset({ durable: true });
        await disposal;
        await Promise.resolve();

        expect(api.send).toHaveBeenCalledTimes(sendsBefore);
        expect(api.onMessage).toHaveBeenCalledTimes(subscriptionsBefore);
        expect(scanner.markAllMarketsStale).not.toHaveBeenCalledWith(
            'RECONNECTED',
        );
    });

    it('keeps a newly started feed isolated from the previous feed cleanup', async () => {
        const first = await startFeed();
        expect(recordStores()).toHaveLength(1);

        let resolveFlush!: () => void;
        recordStores()[0].flush.mockImplementation(
            () =>
                new Promise<void>(resolve => {
                    resolveFlush = resolve;
                }),
        );

        const disposal = first.feed.dispose();

        const second = await startFeed();
        const secondScanner = latestScanner();
        expect(recordStores()).toHaveLength(2);

        emitActiveSymbols(second.api);
        emitHistory(second.api);
        emitTick(second.api, 1);
        expect(secondScanner.feedTick).toHaveBeenCalledTimes(1);

        resolveFlush();
        await disposal;

        expect(recordStores()[0].close).toHaveBeenCalled();
        expect(recordStores()[1].close).not.toHaveBeenCalled();

        emitTick(second.api, 2);
        expect(secondScanner.feedTick).toHaveBeenCalledTimes(2);

        second.feed.stop();
        await second.feed.dispose();
    });
});
