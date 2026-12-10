import { api_base } from '../../external/bot-skeleton/services/api/api-base';
import {
    CONNECTION_STATUS,
    connectionStatus$,
} from '../../external/bot-skeleton/services/api/observables/connection-status-stream';
import {
    isValidUnder7PipSize,
    resolveUnder7PipSizeFromPip,
} from './under7-market';
import { Under7ShadowScanner } from './under7-scanner';
import { createUnder7PersistedTriggerRecordStore } from './under7-record-adapter';
import {
    Under7PersistenceDiagnostics,
    Under7PersistenceRuntime,
} from './under7-persistence-types';
import { Under7TriggerRecordStoreLike } from './under7-trigger-records';
import {
    UNDER7_MAX_BUFFERED_TICKS,
    UNDER7_MAX_PENDING_HISTORY_TICKS,
    UNDER7_SUPPORTED_MARKETS,
    Under7FeedDiagnostics,
    Under7FeedDropReason,
    Under7FeedIgnoreReason,
    Under7RawTick,
    Under7ShadowScannerState,
} from './under7-types';

type Under7Api = NonNullable<typeof api_base.api>;

type BufferedTick = {
    tick: Record<string, any>;
    key: string;
    subscriptionId: string;
};

type PendingRequest = {
    api: Under7Api;
    symbol: string;
    bufferedTicks: BufferedTick[];
    streamGeneration: number;
    timeout: ReturnType<typeof setTimeout>;
};

type DeferredHistory = {
    api: Under7Api;
    subscriptionId: string;
    historyTicks: Array<Omit<Under7RawTick, 'pipSize'>>;
    pendingTicks: BufferedTick[];
    streamGeneration: number;
};

type OwnedSubscription = {
    id: string;
    api: Under7Api;
};

type MetadataKind = 'active_symbols' | 'contracts_for';

type MetadataRequest = {
    api: Under7Api;
    kind: MetadataKind;
    symbol: string | null;
    generation: number;
    timeout: ReturnType<typeof setTimeout>;
};

type MarketMetadata = {
    generation: number;
    pipSize: number | null;
    exchangeOpen: boolean | null;
    tradingSuspended: boolean | null;
    contractSupported: boolean | null;
    name: string | null;
    market: string | null;
};

type Under7FeedRecordStore =
    Under7TriggerRecordStoreLike &
    Partial<Under7PersistenceRuntime>;

type Under7MarketTimeoutConfig = Partial<
    Record<(typeof UNDER7_SUPPORTED_MARKETS)[number], unknown>
>;

const UNDER7_MAX_FRESHNESS_TIMEOUT_MS = 2147483647;

type Under7FeedOptions = {
    focusMarket?: string;
    requestTimeoutMs?: number;
    freshnessTimeoutMs?: Under7MarketTimeoutConfig;
    onError?: (message: string, market?: string) => void;
    maxBufferedTicks?: number;
    maxPendingHistoryTicks?: number;
    recordStore?: Under7FeedRecordStore;
    isVerificationValid?: () => boolean;
};

const idlePersistenceDiagnostics =
    (): Under7PersistenceDiagnostics => ({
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
    });

let nextRequestId = 710000;

const constructingTrustedFeeds = new WeakSet<object>();

const asRecord = (value: unknown): Record<string, any> | null =>
    value !== null && typeof value === 'object'
        ? (value as Record<string, any>)
        : null;

const asString = (value: unknown): string | null => {
    if (typeof value === 'string') return value;
    if (typeof value === 'number' && Number.isFinite(value)) {
        return String(value);
    }
    return null;
};

const toStateBoolean = (value: unknown): boolean | null => {
    if (typeof value === 'boolean') return value;
    if (value === 1 || value === '1' || value === 'true') return true;
    if (value === 0 || value === '0' || value === 'false') return false;
    return null;
};

const isThenable = (value: unknown): value is Promise<unknown> =>
    value !== null &&
    typeof value === 'object' &&
    typeof (value as { then?: unknown }).then === 'function';

const CONTRACT_TYPE_TOKEN = 'DIGITUNDER';

const normalizeContractTypeTokens = (
    value: unknown,
): string[] => {
    if (typeof value === 'string') {
        return value
            .split(/[,|]/)
            .map(token => token.trim().toUpperCase())
            .filter(Boolean);
    }

    if (Array.isArray(value)) {
        const tokens: string[] = [];

        for (const item of value) {
            tokens.push(...normalizeContractTypeTokens(item));
        }

        return tokens;
    }

    return [];
};

const contractsSupportDigitUnder = (
    available: unknown,
): boolean => {
    if (!Array.isArray(available)) return false;

    return available.some(entry => {
        const record = asRecord(entry);

        if (!record) return false;

        return normalizeContractTypeTokens(
            record.contract_type,
        ).includes(CONTRACT_TYPE_TOKEN);
    });
};

const isValidBound = (value: unknown): value is number =>
    typeof value === 'number' &&
    Number.isInteger(value) &&
    value > 0;

/*
 * Observation-only tick feed.
 *
 * It owns its own message listener, request IDs, subscriptions and
 * cleanup, and never reconnects, invalidates or unsubscribes shared API
 * state. Every received tick is classified exactly once, and live ticks
 * are never silently discarded while authoritative pip metadata is
 * unavailable.
 */
export class Under7Feed {
    readonly #scanner: Under7ShadowScanner;
    private readonly requestTimeoutMs: number;
    private readonly freshnessTimeouts =
        new Map<string, number | null>();
    private readonly invalidFreshnessTimeoutMarkets =
        new Set<string>();
    private readonly onError?: Under7FeedOptions['onError'];
    private readonly maxBufferedTicks: number;
    private readonly maxPendingHistoryTicks: number;
    private readonly isVerificationValid?: () => boolean;

    private api: Under7Api | null = null;
    private messageSubscription: { unsubscribe: () => void } | null = null;
    private connectionOpenHandler: (() => void) | null = null;
    private connectionLifecycleHandlers: {
        api: Under7Api;
        onClose: () => void;
        onError: () => void;
    } | null = null;
    private connectionIsOpen = false;
    private reconnectPending = false;
    private connectionStatusSubscription: { unsubscribe: () => void } | null = null;

    private readonly pending = new Map<number, PendingRequest>();
    private readonly ownedSubscriptions = new Map<string, OwnedSubscription>();
    private readonly deferredHistory = new Map<string, DeferredHistory>();
    private readonly metadataRequests =
        new Map<number, MetadataRequest>();
    private readonly freshnessTimers =
        new Map<string, ReturnType<typeof setTimeout>>();
    private readonly marketMetadata =
        new Map<string, MarketMetadata>();
    private readonly requestedContracts = new Set<string>();
    private readonly recordStore: Under7FeedRecordStore;
    private persistenceUnsubscribe: (() => void) | null = null;
    private persistenceCleanup: Promise<void> | null = null;

    private readonly diagnosticsListeners =
        new Set<(diagnostics: Under7FeedDiagnostics) => void>();

    private started = false;
    private terminated = false;
    private generation = 0;
    private streamGeneration = 0;
    private readonly metadataVerifiedGeneration =
        new Map<string, number>();
    private readonly metadataMissingMarkets = new Set<string>();

    private received = 0;
    private accepted = 0;
    private rejected = 0;
    private ignored = 0;
    private dropped = 0;

    private readonly dropReasons =
        new Map<Under7FeedDropReason, number>();
    private readonly ignoreReasons =
        new Map<Under7FeedIgnoreReason, number>();

    /*
     * Bounded exactly-once guard. A duplicate delivery is counted, never
     * reprocessed, so buffered history and live replay cannot double-feed
     * the scanner.
     */
    private readonly processedKeys = new Set<string>();
    private readonly processedOrder: string[] = [];
    private readonly maxProcessedKeys = 50000;
    private dedupeOverflow = false;

    constructor(
        scannerOrOptions: Under7ShadowScanner | Under7FeedOptions = {},
        suppliedOptions: Under7FeedOptions = {},
    ) {
        let options: Under7FeedOptions;

        if (scannerOrOptions instanceof Under7ShadowScanner) {
            this.#scanner = scannerOrOptions;
            options = suppliedOptions;
        } else {
            options = scannerOrOptions;
            constructingTrustedFeeds.add(this);
            try {
                this.#scanner = new Under7ShadowScanner(
                    { focusMarket: options.focusMarket },
                    this,
                );
            } finally {
                constructingTrustedFeeds.delete(this);
            }
        }

        this.requestTimeoutMs = options.requestTimeoutMs ?? 15000;
        const configuredTimeouts =
            options.freshnessTimeoutMs as unknown;
        const isTimeoutConfigRecord =
            configuredTimeouts !== null &&
            typeof configuredTimeouts === 'object' &&
            !Array.isArray(configuredTimeouts);

        for (const market of UNDER7_SUPPORTED_MARKETS) {
            const hasConfiguredValue =
                isTimeoutConfigRecord &&
                Object.prototype.hasOwnProperty.call(
                    configuredTimeouts,
                    market,
                );
            const configuredValue =
                isTimeoutConfigRecord && hasConfiguredValue
                    ? (
                        configuredTimeouts as Under7MarketTimeoutConfig
                    )[market]
                    : undefined;
            const valid =
                typeof configuredValue === 'number' &&
                Number.isSafeInteger(configuredValue) &&
                configuredValue > 0 &&
                configuredValue <=
                    UNDER7_MAX_FRESHNESS_TIMEOUT_MS;

            this.freshnessTimeouts.set(
                market,
                valid ? configuredValue : null,
            );

            if (!valid) {
                this.invalidFreshnessTimeoutMarkets.add(market);
                this.#scanner.markMarketStale(
                    market,
                    'INVALID_FRESHNESS_CONFIGURATION',
                );
            }
        }
        this.onError = options.onError;
        this.maxBufferedTicks = isValidBound(options.maxBufferedTicks)
            ? options.maxBufferedTicks
            : UNDER7_MAX_BUFFERED_TICKS;
        this.maxPendingHistoryTicks = isValidBound(
            options.maxPendingHistoryTicks,
        )
            ? options.maxPendingHistoryTicks
            : UNDER7_MAX_PENDING_HISTORY_TICKS;
        this.isVerificationValid = options.isVerificationValid;
        this.recordStore =
            (scannerOrOptions instanceof Under7ShadowScanner
                ? options.recordStore
                : undefined) ??
            createUnder7PersistedTriggerRecordStore();

        this.#scanner.setTriggerRecordStore(this.recordStore);
        this.persistenceUnsubscribe =
            this.recordStore.subscribePersistenceDiagnostics?.(
                () => this.emitDiagnostics(),
            ) ?? null;
    }

    async start(): Promise<void> {
        if (this.started || this.terminated) return;
        this.started = true;

        this.connectionStatusSubscription = connectionStatus$.subscribe(status => {
            if (status !== CONNECTION_STATUS.OPENED) return;

            const currentApi = api_base.api;
            if (!currentApi || currentApi === this.api) return;

            if (this.api) this.detachApi(this.api);
            void this.attachApi(currentApi);
        });

        const currentApi = api_base.api;
        if (currentApi) {
            await this.attachApi(currentApi);
        }
    }

    stop(): void {
        if (this.terminated) return;
        this.terminated = true;

        if (this.started) {
            this.started = false;
            this.streamGeneration += 1;

            this.connectionStatusSubscription?.unsubscribe();
            this.connectionStatusSubscription = null;

            if (this.api) {
                this.detachApi(this.api);
            }
        }

        this.emitDiagnostics();
        this.persistenceCleanup = this.cleanupRecordStore();
    }

    async dispose(): Promise<void> {
        this.stop();
        await this.persistenceCleanup;
    }

    subscribeDiagnostics(
        listener: (diagnostics: Under7FeedDiagnostics) => void,
    ): () => void {
        this.diagnosticsListeners.add(listener);

        return () => {
            this.diagnosticsListeners.delete(listener);
        };
    }

    subscribeScanner(
        listener: (state: Under7ShadowScannerState) => void,
    ): () => void {
        return this.#scanner.subscribe(listener);
    }

    getScannerState(): Under7ShadowScannerState {
        return this.#scanner.getState();
    }

    getDiagnostics(): Under7FeedDiagnostics {
        let deferred = 0;

        for (const entry of this.deferredHistory.values()) {
            deferred += entry.pendingTicks.length;
        }

        let buffered = 0;

        for (const entry of this.pending.values()) {
            buffered += entry.bufferedTicks.length;
        }

        const metadataMissingMarkets = [
            ...this.metadataMissingMarkets,
        ].sort();

        let metadataAvailable = 0;
        let eligibilityAvailable = 0;

        for (const symbol of UNDER7_SUPPORTED_MARKETS) {
            if (
                this.metadataVerifiedGeneration.get(symbol) ===
                this.generation
            ) {
                metadataAvailable += 1;
            }

            const metadata = this.marketMetadata.get(symbol);

            if (
                metadata?.generation === this.generation &&
                metadata.exchangeOpen !== null &&
                metadata.tradingSuspended !== null &&
                metadata.contractSupported !== null
            ) {
                eligibilityAvailable += 1;
            }
        }

        const dropReasons: Partial<
            Record<Under7FeedDropReason, number>
        > = {};

        for (const [reason, count] of this.dropReasons) {
            dropReasons[reason] = count;
        }

        const ignoreReasons: Partial<
            Record<Under7FeedIgnoreReason, number>
        > = {};

        for (const [reason, count] of this.ignoreReasons) {
            ignoreReasons[reason] = count;
        }

        return {
            started: this.started,
            metadataGeneration: this.generation,
            received: this.received,
            accepted: this.accepted,
            rejected: this.rejected,
            ignored: this.ignored,
            dropped: this.dropped,
            deferred,
            buffered,
            dropReasons,
            ignoreReasons,
            metadataAvailable,
            metadataMissing: metadataMissingMarkets.length,
            metadataMissingMarkets,
            metadataPending: this.metadataRequests.size,
            eligibilityAvailable,
            dedupeKeys: this.processedKeys.size,
            dedupeOverflow: this.dedupeOverflow,
            invalidFreshnessTimeoutMarkets: [
                ...this.invalidFreshnessTimeoutMarkets,
            ].sort(),
            persistence:
                this.recordStore.getPersistenceDiagnostics?.() ??
                idlePersistenceDiagnostics(),
        };
    }

    private async attachApi(api: Under7Api): Promise<void> {
        if (!this.started || this.api === api) {
            return Promise.resolve();
        }

        const requiresGenerationReset = this.generation > 0;
        this.api = api;

        /*
         * Metadata must be re-verified for every API instance. No pip
         * size is carried over from a previous generation.
         */
        this.generation += 1;
        this.streamGeneration += 1;
        const streamGeneration = this.streamGeneration;
        this.metadataVerifiedGeneration.clear();
        this.metadataMissingMarkets.clear();
        this.marketMetadata.clear();
        this.requestedContracts.clear();
        this.processedKeys.clear();
        this.processedOrder.length = 0;
        this.dedupeOverflow = false;

        /*
         * D9: nothing observed under a previous API generation survives.
         * Ledgers, learned pip sizes and eligibility are all cleared before
         * metadata for this generation is requested.
         */
        const resetPromise: Promise<boolean> = requiresGenerationReset
            ? this.#scanner.resetForGeneration().then(reset => {
                  if (
                      !this.started ||
                      this.api !== api ||
                      this.streamGeneration !== streamGeneration
                  ) {
                      return false;
                  }
                  if (!reset.durable) {
                      this.reportError(
                          reset.error ??
                              'Under7 generation invalidation was not durably recorded.',
                      );
                      return false;
                  }
                  return true;
              })
            : (
                this.#scanner.initializeGeneration(),
                Promise.resolve(true)
            );
        this.emitDiagnostics();

        // Listen before sending history requests so early live ticks can be buffered.
        this.subscribeToMessages(api, streamGeneration);

        const onClose = () => {
            if (this.api !== api || !this.started) return;
            if (!this.connectionIsOpen && this.reconnectPending) {
                return;
            }

            this.connectionIsOpen = false;
            this.reconnectPending = true;
            this.messageSubscription?.unsubscribe();
            this.messageSubscription = null;
            this.clearFreshnessTimers();
            this.marketMetadata.clear();
            this.metadataVerifiedGeneration.clear();
            this.metadataMissingMarkets.clear();
            this.requestedContracts.clear();
            this.invalidateConnectionRequests(api);
        this.#scanner.markAllMarketsStale('FEED_OUTAGE');
            this.emitDiagnostics();
        };

        const onError = () => {
            if (this.api !== api || !this.started) return;
            if (this.reconnectPending) return;

            this.connectionIsOpen = false;
            this.reconnectPending = true;
            this.messageSubscription?.unsubscribe();
            this.messageSubscription = null;
            this.clearFreshnessTimers();
            this.marketMetadata.clear();
            this.metadataVerifiedGeneration.clear();
            this.metadataMissingMarkets.clear();
            this.requestedContracts.clear();
            this.invalidateConnectionRequests(api);
            this.#scanner.markAllMarketsStale('FEED_OUTAGE');
            this.emitDiagnostics();
        };

        api.connection.addEventListener('close', onClose);
        api.connection.addEventListener('error', onError);
        this.connectionLifecycleHandlers = {
            api,
            onClose,
            onError,
        };

        const onOpen = async () => {
            if (this.api !== api || !this.started) return;

            if (this.connectionIsOpen) return;

            this.connectionIsOpen = true;

            if (requiresGenerationReset) {
                const resetDurable = await resetPromise;
                if (
                    !this.isActiveStream(api, streamGeneration) ||
                    !resetDurable
                ) {
                    return;
                }
            }

            if (this.reconnectPending) {
                this.reconnectPending = false;
                this.generation += 1;
                this.streamGeneration += 1;
                const streamGeneration = this.streamGeneration;
                this.metadataVerifiedGeneration.clear();
                this.metadataMissingMarkets.clear();
                this.marketMetadata.clear();
                this.requestedContracts.clear();
                this.processedKeys.clear();
                this.processedOrder.length = 0;
                this.dedupeOverflow = false;
                const reset = await this.#scanner.resetForGeneration();

                /*
                 * A stop()/dispose() or another API handover can complete
                 * during the awaited reset. Only continue when this exact
                 * API/stream generation is still the active one.
                 */
                if (!this.isActiveStream(api, streamGeneration)) {
                    return;
                }

                if (!reset.durable) {
                    this.reportError(
                        reset.error ??
                            'Under7 reconnect invalidation was not durably recorded.',
                    );
                    this.emitDiagnostics();
                    return;
                }
                this.#scanner.markAllMarketsStale('RECONNECTED');
                this.subscribeToMessages(api, streamGeneration);
            }

            this.requestMarketMetadata(api);

            for (const symbol of UNDER7_SUPPORTED_MARKETS) {
                this.requestMarketHistory(api, symbol);
            }
        };

        this.connectionOpenHandler = onOpen;
        api.connection.addEventListener('open', onOpen);

        if (api.connection.readyState === 0) {
            await resetPromise;
            return;
        }

        this.connectionIsOpen = true;

        if (requiresGenerationReset) {
            const resetDurable = await resetPromise;

            /*
             * stop()/dispose() may run while the generation reset is
             * awaiting. Never send requests for an API or stream generation
             * that is no longer active, or whose prior evidence has not been
             * durably invalidated.
             */
            if (
                !this.isActiveStream(api, streamGeneration) ||
                !resetDurable
            ) {
                return;
            }
        }

        this.requestMarketMetadata(api);

        for (const symbol of UNDER7_SUPPORTED_MARKETS) {
            this.requestMarketHistory(api, symbol);
        }

        await resetPromise;
    }

    private detachApi(api: Under7Api): void {
        if (this.started) {
            this.clearFreshnessTimers();
            this.#scanner.markAllMarketsStale('API_DETACHED');
        }

        if (this.api === api) {
            if (this.connectionOpenHandler) {
                api.connection.removeEventListener(
                    'open',
                    this.connectionOpenHandler,
                );
                this.connectionOpenHandler = null;
            }

            if (
                this.connectionLifecycleHandlers?.api === api
            ) {
                api.connection.removeEventListener(
                    'close',
                    this.connectionLifecycleHandlers.onClose,
                );
                api.connection.removeEventListener(
                    'error',
                    this.connectionLifecycleHandlers.onError,
                );
                this.connectionLifecycleHandlers = null;
            }

            this.messageSubscription?.unsubscribe();
            this.messageSubscription = null;
            this.clearFreshnessTimers();
            this.connectionIsOpen = false;
            this.reconnectPending = false;
            this.api = null;
        }

        for (const [requestId, request] of this.pending.entries()) {
            if (request.api !== api) continue;

            clearTimeout(request.timeout);
            this.dropBufferedTicks(
                request.bufferedTicks,
                'API_DETACHED',
            );
            this.pending.delete(requestId);
            this.#scanner.markMarketStale(
                request.symbol,
                'API_DETACHED',
            );
        }

        for (const [symbol, deferred] of this.deferredHistory.entries()) {
            if (deferred.api === api) {
                this.dropBufferedTicks(
                    deferred.pendingTicks,
                    'API_DETACHED',
                );
                this.deferredHistory.delete(symbol);
            }
        }

        for (const [requestId, request] of this.metadataRequests.entries()) {
            if (request.api !== api) continue;

            clearTimeout(request.timeout);
            this.metadataRequests.delete(requestId);
        }

        // Forget only subscriptions created by this feed on their original API.
        for (const [symbol, owned] of this.ownedSubscriptions.entries()) {
            if (owned.api !== api) continue;

            this.ownedSubscriptions.delete(symbol);

            try {
                api.send({ forget: owned.id });
            } catch (error) {
                this.reportError(
                    `Could not forget Under7 subscription: ${String(error)}`,
                    symbol,
                );
            }
        }

        this.emitDiagnostics();
    }

    private requestMarketHistory(api: Under7Api, symbol: string): void {
        if (this.api !== api || !this.started) return;

        if (api.connection.readyState !== 1) {
            this.reportError('Shared Deriv API connection is not open.', symbol);
            return;
        }

        const requestId = ++nextRequestId;

        const timeout = setTimeout(() => {
            const pending = this.pending.get(requestId);
            if (!pending || pending.api !== api) return;

            this.pending.delete(requestId);
            this.dropBufferedTicks(
                pending.bufferedTicks,
                'HISTORY_TIMEOUT',
            );
            this.#scanner.markMarketStale(
                symbol,
                'HISTORY_TIMEOUT',
            );
            this.reportError('History request timed out.', symbol);
            this.emitDiagnostics();
        }, this.requestTimeoutMs);

        this.pending.set(requestId, {
            api,
            symbol,
            bufferedTicks: [],
            streamGeneration: this.streamGeneration,
            timeout,
        });

        try {
            api.send({
                req_id: requestId,
                ticks_history: symbol,
                end: 'latest',
                count: 1000,
                style: 'ticks',
                subscribe: 1,
            });
        } catch (error) {
            clearTimeout(timeout);
            this.pending.delete(requestId);
            this.reportError(
                `History request failed: ${String(error)}`,
                symbol,
            );
            this.emitDiagnostics();
        }
    }

    /*
     * Feed-owned metadata. The Under7 feed asks for full active symbols so
     * it can verify exchange state, suspension, pip size and DIGITUNDER
     * support itself instead of trusting a shared brief response or a
     * globally mutated pip table.
     */
    private requestMarketMetadata(api: Under7Api): void {
        if (this.api !== api || !this.started) return;
        if (api.connection.readyState !== 1) return;

        const requestId = ++nextRequestId;
        const generation = this.generation;

        const timeout = setTimeout(() => {
            const request = this.metadataRequests.get(requestId);
            if (!request || request.api !== api) return;

            this.metadataRequests.delete(requestId);
            this.reportError('Market metadata request timed out.');
            this.markMetadataUnavailable();
            this.emitDiagnostics();
        }, this.requestTimeoutMs);

        this.metadataRequests.set(requestId, {
            api,
            kind: 'active_symbols',
            symbol: null,
            generation,
            timeout,
        });

        try {
            const result = api.send({
                req_id: requestId,
                active_symbols: 'full',
            });

            if (isThenable(result)) {
                result
                    .then(payload =>
                        this.handleMetadataPayload(
                            api,
                            requestId,
                            payload,
                        ),
                    )
                    .catch(error =>
                        this.handleMetadataFailure(
                            api,
                            requestId,
                            error,
                        ),
                    );
            }
        } catch (error) {
            this.handleMetadataFailure(api, requestId, error);
        }
    }

    private requestContractsFor(
        api: Under7Api,
        symbol: string,
    ): void {
        const key = `${this.generation}|${symbol}`;

        if (this.requestedContracts.has(key)) return;
        this.requestedContracts.add(key);

        if (this.api !== api || !this.started) return;
        if (api.connection.readyState !== 1) return;

        const requestId = ++nextRequestId;
        const generation = this.generation;

        const timeout = setTimeout(() => {
            const request = this.metadataRequests.get(requestId);
            if (!request || request.api !== api) return;

            this.metadataRequests.delete(requestId);
            this.reportError(
                'Contract metadata request timed out.',
                symbol,
            );
            this.updateMarketMetadata(symbol, {
                contractSupported: null,
            });
            this.emitDiagnostics();
        }, this.requestTimeoutMs);

        this.metadataRequests.set(requestId, {
            api,
            kind: 'contracts_for',
            symbol,
            generation,
            timeout,
        });

        try {
            const result = api.send({
                req_id: requestId,
                contracts_for: symbol,
            });

            if (isThenable(result)) {
                result
                    .then(payload =>
                        this.handleMetadataPayload(
                            api,
                            requestId,
                            payload,
                        ),
                    )
                    .catch(error =>
                        this.handleMetadataFailure(
                            api,
                            requestId,
                            error,
                        ),
                    );
            }
        } catch (error) {
            this.handleMetadataFailure(api, requestId, error);
        }
    }

    private handleMetadataPayload(
        api: Under7Api,
        requestId: number,
        payload: unknown,
    ): void {
        const record = asRecord(payload);
        if (!record) return;

        this.handleMetadataResponse(
            api,
            requestId,
            asRecord(record.data) ?? record,
        );
    }

    private handleMetadataFailure(
        api: Under7Api,
        requestId: number,
        error: unknown,
    ): void {
        const request = this.metadataRequests.get(requestId);
        if (!request || request.api !== api) return;

        clearTimeout(request.timeout);
        this.metadataRequests.delete(requestId);

        this.reportError(
            `Market metadata request failed: ${String(error)}`,
            request.symbol ?? undefined,
        );

        if (request.kind === 'active_symbols') {
            this.markMetadataUnavailable();
        }

        this.emitDiagnostics();
    }

    private handleMetadataResponse(
        api: Under7Api,
        requestId: number,
        data: Record<string, any>,
    ): void {
        const request = this.metadataRequests.get(requestId);
        if (!request || request.api !== api) return;

        clearTimeout(request.timeout);
        this.metadataRequests.delete(requestId);

        if (
            this.api !== api ||
            request.generation !== this.generation
        ) {
            return;
        }

        if (!this.canProcess(this.streamGeneration)) return;

        if (data.error) {
            this.reportError(
                String(
                    data.error.message ??
                        'Market metadata request returned an error.',
                ),
                request.symbol ?? undefined,
            );

            if (request.kind === 'active_symbols') {
                this.markMetadataUnavailable();
            }

            this.emitDiagnostics();
            return;
        }

        if (request.kind === 'active_symbols') {
            this.applyActiveSymbols(api, data);
        } else if (request.symbol) {
            this.applyContractsFor(request.symbol, data);
        }

        this.flushDeferredReadyMarkets();
        this.emitDiagnostics();
    }

    private applyActiveSymbols(
        api: Under7Api,
        data: Record<string, any>,
    ): void {
        const rows = Array.isArray(data.active_symbols)
            ? data.active_symbols
            : null;

        if (!rows) {
            this.reportError(
                'Active symbols response is missing active_symbols.',
            );
            this.markMetadataUnavailable();
            return;
        }

        const seen = new Set<string>();

        for (const row of rows) {
            const record = asRecord(row);
            if (!record) continue;

            const symbol = asString(record.symbol);
            if (
                !symbol ||
                !UNDER7_SUPPORTED_MARKETS.includes(
                    symbol as any,
                )
            ) {
                continue;
            }

            seen.add(symbol);

            this.updateMarketMetadata(symbol, {
                pipSize: resolveUnder7PipSizeFromPip(
                    record.pip,
                ),
                exchangeOpen: toStateBoolean(
                    record.exchange_is_open,
                ),
                tradingSuspended: toStateBoolean(
                    record.is_trading_suspended,
                ),
                name: asString(record.display_name),
                market: asString(record.market),
            });

            this.requestContractsFor(api, symbol);
        }

        for (const symbol of UNDER7_SUPPORTED_MARKETS) {
            if (seen.has(symbol)) continue;

            this.updateMarketMetadata(symbol, {
                pipSize: null,
                exchangeOpen: null,
                tradingSuspended: null,
                contractSupported: null,
            });
        }
    }

    private applyContractsFor(
        symbol: string,
        data: Record<string, any>,
    ): void {
        const contracts = asRecord(data.contracts_for);
        const available =
            contracts?.available ?? data.available;

        if (!Array.isArray(available)) {
            this.reportError(
                'Contract metadata response is missing available contracts.',
                symbol,
            );
            this.updateMarketMetadata(symbol, {
                contractSupported: null,
            });
            return;
        }

        this.updateMarketMetadata(symbol, {
            contractSupported:
                contractsSupportDigitUnder(available),
        });
    }

    private markMetadataUnavailable(): void {
        for (const symbol of UNDER7_SUPPORTED_MARKETS) {
            this.updateMarketMetadata(symbol, {
                pipSize: null,
                exchangeOpen: null,
                tradingSuspended: null,
                contractSupported: null,
            });
        }
    }

    private updateMarketMetadata(
        symbol: string,
        patch: Partial<MarketMetadata>,
    ): void {
        const existing = this.marketMetadata.get(symbol);

        const next: MarketMetadata = {
            generation: this.generation,
            pipSize: existing?.pipSize ?? null,
            exchangeOpen: existing?.exchangeOpen ?? null,
            tradingSuspended:
                existing?.tradingSuspended ?? null,
            contractSupported:
                existing?.contractSupported ?? null,
            name: existing?.name ?? null,
            market: existing?.market ?? null,
            ...patch,
        };

        next.generation = this.generation;

        this.marketMetadata.set(symbol, next);

        this.#scanner.applyMarketMetadata(symbol, {
            symbol,
            name: next.name,
            market: next.market,
            pipSize: next.pipSize,
            exchangeOpen: next.exchangeOpen,
            tradingSuspended: next.tradingSuspended,
            contractSupported: next.contractSupported,
        });

        if (
            isValidUnder7PipSize(next.pipSize) &&
            next.generation === this.generation
        ) {
            this.metadataVerifiedGeneration.set(
                symbol,
                this.generation,
            );
            this.metadataMissingMarkets.delete(symbol);
        } else {
            this.metadataVerifiedGeneration.delete(symbol);
            this.metadataMissingMarkets.add(symbol);
        }
    }

    private flushDeferredReadyMarkets(): void {
        for (const symbol of [
            ...this.deferredHistory.keys(),
        ]) {
            const deferred =
                this.deferredHistory.get(symbol);
            if (!deferred) continue;

            const pipSize = this.getFeedPipSize(symbol);
            if (pipSize === null) continue;

            this.flushDeferred(
                symbol,
                deferred,
                pipSize,
                deferred.streamGeneration,
            );
        }
    }

    private subscribeToMessages(
        api: Under7Api,
        streamGeneration: number,
    ): void {
        this.messageSubscription?.unsubscribe();
        this.messageSubscription = api.onMessage().subscribe(message => {
            this.handleMessage(api, message, streamGeneration);
        });
    }

    private isActiveStream(
        api: Under7Api,
        streamGeneration: number,
    ): boolean {
        return (
            this.started &&
            this.connectionIsOpen &&
            this.api === api &&
            this.streamGeneration === streamGeneration
        );
    }

    private canProcess(streamGeneration: number): boolean {
        return (
            this.started &&
            this.streamGeneration === streamGeneration &&
            (this.isVerificationValid?.() ?? true)
        );
    }

    private handleMessage(
        api: Under7Api,
        message: unknown,
        streamGeneration: number,
    ): void {
        if (
            this.api !== api ||
            this.streamGeneration !== streamGeneration ||
            !this.canProcess(streamGeneration)
        ) return;

        const envelope = asRecord(message);
        const data = asRecord(envelope?.data) ?? envelope;
        if (!data) return;

        const requestId =
            typeof data.req_id === 'number' ? data.req_id : null;

        if (
            requestId !== null &&
            this.metadataRequests.has(requestId)
        ) {
            this.handleMetadataResponse(
                api,
                requestId,
                data,
            );
            return;
        }

        if (requestId !== null && this.pending.has(requestId)) {
            void this.handleHistoryResponse(api, requestId, data, streamGeneration);
            return;
        }

        if (data.msg_type !== 'tick') return;

        const tick = asRecord(data.tick);
        if (!tick) return;

        const symbol = asString(tick.symbol);
        if (!symbol || !UNDER7_SUPPORTED_MARKETS.includes(symbol as any)) {
            return;
        }

        this.received += 1;

        const subscriptionId = asString(data.subscription?.id);

        if (!subscriptionId) {
            this.recordIgnore('NO_SUBSCRIPTION');
            this.emitDiagnostics();
            return;
        }

        // Buffer possible early live messages until the history response
        // reveals the subscription ID belonging to this request.
        const pendingRequest = Array.from(this.pending.values()).find(
            request => request.api === api && request.symbol === symbol,
        );

        if (pendingRequest) {
            this.bufferPendingTick(
                pendingRequest,
                tick,
                subscriptionId,
            );
            this.emitDiagnostics();
            return;
        }

        const owned = this.ownedSubscriptions.get(symbol);
        if (!owned || owned.api !== api || owned.id !== subscriptionId) {
            this.recordIgnore('FOREIGN_SUBSCRIPTION');
            this.emitDiagnostics();
            return;
        }

        this.handleOwnedLiveTick(
            api,
            symbol,
            subscriptionId,
            tick,
            streamGeneration,
        );
        this.emitDiagnostics();
    }

    private handleOwnedLiveTick(
        api: Under7Api,
        symbol: string,
        subscriptionId: string,
        tick: Record<string, any>,
        streamGeneration: number,
    ): void {
        const deferred = this.deferredHistory.get(symbol);

        if (
            deferred &&
            deferred.api === api &&
            deferred.subscriptionId === subscriptionId
        ) {
            const pipSize = this.getFeedPipSize(symbol);

            /*
             * Do not process history or live ticks until authoritative
             * metadata supplies a valid pip size for this generation.
             */
            if (pipSize === null) {
                this.enqueueDeferred(
                    symbol,
                    deferred,
                    tick,
                    subscriptionId,
                );
                return;
            }

            this.flushDeferred(symbol, deferred, pipSize, streamGeneration);
        }

        this.processLiveTick(symbol, tick, subscriptionId, streamGeneration);
    }

    private async handleHistoryResponse(
        api: Under7Api,
        requestId: number,
        data: Record<string, any>,
        streamGeneration: number,
    ): Promise<void> {
        const pending = this.pending.get(requestId);
        if (!pending || pending.api !== api) return;
        if (!this.canProcess(streamGeneration)) return;

        clearTimeout(pending.timeout);
        this.pending.delete(requestId);

        if (data.error) {
            this.dropBufferedTicks(
                pending.bufferedTicks,
                'HISTORY_FAILED',
            );
            this.#scanner.markMarketStale(
                pending.symbol,
                'HISTORY_FAILED',
            );
            this.reportError(
                String(data.error.message ?? 'Deriv history request returned an error.'),
                pending.symbol,
            );
            this.emitDiagnostics();
            return;
        }

        const history = asRecord(data.history);
        const times = history?.times;
        const prices = history?.prices;

        if (!Array.isArray(times) || !Array.isArray(prices)) {
            this.dropBufferedTicks(
                pending.bufferedTicks,
                'HISTORY_FAILED',
            );
            this.#scanner.markMarketStale(
                pending.symbol,
                'HISTORY_FAILED',
            );
            this.reportError('History response is missing times or prices.', pending.symbol);
            this.emitDiagnostics();
            return;
        }

        const subscriptionId = asString(data.subscription?.id);
        if (!subscriptionId) {
            this.dropBufferedTicks(
                pending.bufferedTicks,
                'HISTORY_FAILED',
            );
            this.reportError(
                'History response did not provide a subscription ID.',
                pending.symbol,
            );
            this.emitDiagnostics();
            return;
        }

        if (this.api !== api) {
            /*
             * The owning API is no longer active. Count the buffered live
             * ticks as dropped so the accounting invariant still holds.
             */
            this.dropBufferedTicks(
                pending.bufferedTicks,
                'API_DETACHED',
            );
            this.emitDiagnostics();
            return;
        }

        if (!this.canProcess(streamGeneration)) return;

        /*
         * A replacement subscription starts a new evidence generation for
         * that market. Forget the old stream and reset its ledger before
         * the new history is fed.
         */
        const previousOwned =
            this.ownedSubscriptions.get(pending.symbol);

        if (
            previousOwned &&
            previousOwned.api === api &&
            previousOwned.id !== subscriptionId
        ) {
            this.ownedSubscriptions.delete(pending.symbol);

            try {
                api.send({ forget: previousOwned.id });
            } catch (error) {
                this.reportError(
                    `Could not forget replaced Under7 subscription: ${String(error)}`,
                    pending.symbol,
                );
            }

            const reset = await this.#scanner.resetMarket(
                pending.symbol,
            );
            if (!this.canProcess(streamGeneration)) return;
            if (!reset.durable) {
                this.reportError(
                    reset.error ??
                        'Under7 subscription replacement was not durably recorded.',
                    pending.symbol,
                );
                this.emitDiagnostics();
                return;
            }
        }

        this.ownedSubscriptions.set(pending.symbol, {
            id: subscriptionId,
            api,
        });

        const historyTicks: Array<Omit<Under7RawTick, 'pipSize'>> = [];

        for (let index = 0; index < Math.min(times.length, prices.length); index += 1) {
            const epoch = Number(times[index]);
            const quote = asString(prices[index]);

            if (!Number.isInteger(epoch) || epoch < 0 || quote === null) {
                continue;
            }

            historyTicks.push({
                market: pending.symbol,
                quote,
                epoch,
            });
        }

        const pipSize = this.getFeedPipSize(pending.symbol);

        if (!this.canProcess(streamGeneration)) return;

        if (pipSize !== null) {
            if (historyTicks.length > 0) {
                this.#scanner.feedHistory(
                    historyTicks.map(historyTick => ({
                        ...historyTick,
                        pipSize,
                    })),
                );
            }

            this.replayBufferedTicks(
                pending.symbol,
                subscriptionId,
                pending.bufferedTicks,
                streamGeneration,
            );
            this.armFreshnessTimer(
                pending.symbol,
                api,
                subscriptionId,
            );
        } else {
            const existing = this.deferredHistory.get(
                pending.symbol,
            );

            if (existing) {
                this.dropBufferedTicks(
                    existing.pendingTicks,
                    'SUPERSEDED_HISTORY',
                );
            }

            this.deferredHistory.set(pending.symbol, {
                api,
                subscriptionId,
                historyTicks,
                pendingTicks: pending.bufferedTicks,
                streamGeneration,
            });
        }

        this.emitDiagnostics();
    }

    private bufferPendingTick(
        request: PendingRequest,
        tick: Record<string, any>,
        subscriptionId: string,
    ): void {
        const key = this.tickKey(
            request.symbol,
            tick,
            subscriptionId,
        );

        if (
            request.bufferedTicks.some(
                buffered => buffered.key === key,
            )
        ) {
            this.recordDrop('DUPLICATE_DELIVERY');
            return;
        }

        /*
         * Drop the oldest buffered tick on overflow so the newest
         * contiguous evidence survives; the drop is counted.
         */
        if (
            request.bufferedTicks.length >=
            this.maxPendingHistoryTicks
        ) {
            request.bufferedTicks.shift();
            this.recordDrop('PENDING_HISTORY_OVERFLOW');
        }

        request.bufferedTicks.push({
            tick,
            key,
            subscriptionId,
        });
    }

    private enqueueDeferred(
        symbol: string,
        deferred: DeferredHistory,
        tick: Record<string, any>,
        subscriptionId: string,
    ): void {
        const key = this.tickKey(
            symbol,
            tick,
            subscriptionId,
        );

        if (
            deferred.pendingTicks.some(
                buffered => buffered.key === key,
            )
        ) {
            this.recordDrop('DUPLICATE_DELIVERY');
            return;
        }

        if (
            deferred.pendingTicks.length >=
            this.maxBufferedTicks
        ) {
            deferred.pendingTicks.shift();
            this.recordDrop('DEFERRED_QUEUE_OVERFLOW');
        }

        deferred.pendingTicks.push({
            tick,
            key,
            subscriptionId,
        });
    }

    private flushDeferred(
        symbol: string,
        deferred: DeferredHistory,
        pipSize: number,
        streamGeneration: number,
    ): void {
        if (!this.canProcess(streamGeneration)) return;
        this.deferredHistory.delete(symbol);

        /*
         * History is fed before buffered live ticks so evidence order is
         * preserved. The exactly-once guard still applies to every tick.
         */
        if (deferred.historyTicks.length > 0) {
                this.#scanner.feedHistory(
                deferred.historyTicks.map(historyTick => ({
                    ...historyTick,
                    pipSize,
                })),
            );
        }

        for (const buffered of deferred.pendingTicks) {
            if (
                buffered.subscriptionId !==
                deferred.subscriptionId
            ) {
                this.recordIgnore('FOREIGN_SUBSCRIPTION');
                continue;
            }

            this.processLiveTick(
                symbol,
                buffered.tick,
                buffered.subscriptionId,
                streamGeneration,
            );
        }

        deferred.pendingTicks.length = 0;
    }

    private getFeedPipSize(symbol: string): number | null {
        const metadata = this.marketMetadata.get(symbol);

        if (
            metadata &&
            metadata.generation === this.generation &&
            isValidUnder7PipSize(metadata.pipSize)
        ) {
            this.metadataVerifiedGeneration.set(
                symbol,
                this.generation,
            );
            this.metadataMissingMarkets.delete(symbol);
            return metadata.pipSize;
        }

        this.metadataVerifiedGeneration.delete(symbol);
        this.metadataMissingMarkets.add(symbol);
        return null;
    }

    private replayBufferedTicks(
        symbol: string,
        subscriptionId: string,
        bufferedTicks: readonly BufferedTick[],
        streamGeneration: number,
    ): void {
        if (!this.canProcess(streamGeneration)) return;
        for (const buffered of bufferedTicks) {
            if (buffered.subscriptionId !== subscriptionId) {
                this.recordIgnore('FOREIGN_SUBSCRIPTION');
                continue;
            }

            this.processLiveTick(
                symbol,
                buffered.tick,
                buffered.subscriptionId,
                streamGeneration,
            );
        }
    }

    private processLiveTick(
        symbol: string,
        tick: Record<string, any>,
        subscriptionId?: string,
        streamGeneration = this.streamGeneration,
    ): void {
        if (!this.canProcess(streamGeneration)) return;
        const key = this.tickKey(
            symbol,
            tick,
            subscriptionId,
        );

        if (this.hasProcessed(key)) {
            this.recordDrop('DUPLICATE_DELIVERY');
            return;
        }

        const epoch = Number(tick.epoch);
        const quote = asString(tick.quote);

        if (!Number.isInteger(epoch) || epoch < 0 || quote === null) {
            this.rememberProcessed(key);
            this.recordDrop('INVALID_TICK');
            return;
        }

        this.rememberProcessed(key);

        const pipSize = this.getFeedPipSize(symbol);

        /*
         * The installed Deriv tick contract documents no authoritative tick
         * sequence. Do not promote an undocumented extension field to D8
         * evidence; the ledger must keep live continuity UNKNOWN.
         */
        const sequenceId = null;

        const result = this.#scanner.feedTick({
            market: symbol,
            quote,
            epoch,
            pipSize,
            sequenceId,
        });

        if (result.accepted) {
            this.accepted += 1;
            this.armFreshnessTimer(
                symbol,
                this.api ?? undefined,
                subscriptionId,
            );
        }

        if (result.rejected) {
            this.rejected += 1;
        }
    }

    private armFreshnessTimer(
        symbol: string,
        api: Under7Api | undefined,
        subscriptionId: string,
    ): void {
        if (!api || this.api !== api || !this.started) return;

        const timeoutMs =
            this.freshnessTimeouts.get(symbol) ?? null;

        if (timeoutMs === null) {
            this.#scanner.markMarketStale(
                symbol,
                'INVALID_FRESHNESS_CONFIGURATION',
            );
            this.emitDiagnostics();
            return;
        }

        const existing = this.freshnessTimers.get(symbol);
        if (existing) clearTimeout(existing);

        const timer = setTimeout(() => {
            const owned = this.ownedSubscriptions.get(symbol);
            if (
                this.api !== api ||
                !owned ||
                owned.id !== subscriptionId
            ) {
                return;
            }

            this.freshnessTimers.delete(symbol);
            this.#scanner.markMarketStale(
                symbol,
                'FEED_OUTAGE',
            );
            this.emitDiagnostics();
        }, timeoutMs);

        this.freshnessTimers.set(symbol, timer);
    }

    private clearFreshnessTimers(): void {
        for (const timer of this.freshnessTimers.values()) {
            clearTimeout(timer);
        }
        this.freshnessTimers.clear();
    }

    private invalidateConnectionRequests(api: Under7Api): void {
        for (const [requestId, request] of this.pending.entries()) {
            if (request.api !== api) continue;

            clearTimeout(request.timeout);
            this.dropBufferedTicks(
                request.bufferedTicks,
                'API_DETACHED',
            );
            this.pending.delete(requestId);
        }

        for (const [requestId, request] of this.metadataRequests.entries()) {
            if (request.api !== api) continue;

            clearTimeout(request.timeout);
            this.metadataRequests.delete(requestId);
        }

        for (const [symbol, deferred] of this.deferredHistory.entries()) {
            if (deferred.api !== api) continue;

            this.dropBufferedTicks(
                deferred.pendingTicks,
                'API_DETACHED',
            );
            this.deferredHistory.delete(symbol);
        }

        for (const [symbol, owned] of this.ownedSubscriptions.entries()) {
            if (owned.api === api) {
                this.ownedSubscriptions.delete(symbol);
            }
        }
    }

    private tickKey(
        symbol: string,
        tick: Record<string, any>,
        subscriptionId?: string,
    ): string {
        const subscription =
            subscriptionId ??
            this.ownedSubscriptions.get(symbol)?.id ??
            'none';
        /*
         * No documented Deriv tick sequence is available, so dedupe uses
         * the observed stream tuple without treating it as continuity proof.
         */
        const identity = `${asString(tick.epoch) ?? 'invalid'}|${
            asString(tick.quote) ?? 'invalid'
        }`;

        /*
         * Generation and subscription are part of identity so a replacement
         * stream cannot be mistaken for a duplicate of the previous one.
         */
        return `${this.generation}|${symbol}|${subscription}|${identity}`;
    }

    private hasProcessed(key: string): boolean {
        return this.processedKeys.has(key);
    }

    private rememberProcessed(key: string): void {
        if (this.processedKeys.has(key)) return;

        this.processedKeys.add(key);
        this.processedOrder.push(key);

        if (this.processedOrder.length > this.maxProcessedKeys) {
            const oldest = this.processedOrder.shift();

            if (oldest !== undefined) {
                this.processedKeys.delete(oldest);
                this.dedupeOverflow = true;
            }
        }
    }

    private dropBufferedTicks(
        ticks: readonly BufferedTick[],
        reason: Under7FeedDropReason,
    ): void {
        if (ticks.length === 0) return;

        this.recordDrop(reason, ticks.length);
    }

    private recordDrop(
        reason: Under7FeedDropReason,
        count = 1,
    ): void {
        this.dropped += count;
        this.dropReasons.set(
            reason,
            (this.dropReasons.get(reason) ?? 0) + count,
        );
    }

    private recordIgnore(reason: Under7FeedIgnoreReason): void {
        this.ignored += 1;
        this.ignoreReasons.set(
            reason,
            (this.ignoreReasons.get(reason) ?? 0) + 1,
        );
    }

    private async cleanupRecordStore(): Promise<void> {
        const errors: string[] = [];
        const cleanupSteps: Array<() => Promise<unknown>> = [
            () => Promise.resolve(this.recordStore.flush?.()),
            () => this.#scanner.flushLifecycleAudit(),
            () => Promise.resolve(this.recordStore.close?.()),
            () => this.#scanner.closeLifecycleAudit(),
        ];

        try {
            for (const cleanup of cleanupSteps) {
                try {
                    await cleanup();
                } catch (error) {
                    errors.push(
                        error instanceof Error
                            ? error.message
                            : String(error),
                    );
                }
            }

            if (errors.length > 0) {
                this.reportError(
                    `Under7 evidence cleanup failed: ${errors.join('; ')}`,
                );
            }
        } finally {
            this.persistenceUnsubscribe?.();
            this.persistenceUnsubscribe = null;
            this.emitDiagnostics();
        }
    }

    private emitDiagnostics(): void {
        if (this.diagnosticsListeners.size === 0) return;

        const diagnostics = this.getDiagnostics();

        for (const listener of this.diagnosticsListeners) {
            listener(diagnostics);
        }
    }

    private reportError(message: string, market?: string): void {
        this.onError?.(message, market);
    }
}

export const claimUnder7FeedIngress = (
    owner: object,
): boolean => {
    if (
        !(owner instanceof Under7Feed) ||
        !constructingTrustedFeeds.has(owner)
    ) {
        return false;
    }

    constructingTrustedFeeds.delete(owner);
    return true;
};
