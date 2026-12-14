import { api_base } from '../../../external/bot-skeleton/services/api/api-base';
import { activeSymbolCategorizationService } from '../../../services/active-symbol-categorization.service';

// API Response interfaces for trading times
interface TradingTimesApiResponse {
    trading_times?: {
        markets: Array<{
            name: string;
            submarkets?: Array<{
                name: string;
                symbols?: Array<{
                    symbol: string;
                    display_name: string;
                }>;
            }>;
        }>;
    };
    error?: {
        message?: string;
        code?: string;
    };
}

interface CachedTradingTimes {
    markets: Array<{
        name: string;
        submarkets?: Array<{
            name: string;
            symbols?: Array<{
                symbol: string;
                display_name: string;
            }>;
        }>;
    }>;
}

const WEBSOCKET_CONNECTING = 0;
const WEBSOCKET_OPEN = 1;
const WEBSOCKET_CLOSING = 2;
const WEBSOCKET_CLOSED = 3;

type DerivConnection = {
    readyState: number;
    addEventListener: (event: string, callback: () => void) => void;
    removeEventListener: (event: string, callback: () => void) => void;
};

type DerivApi = {
    connection: DerivConnection;
    send: (request: { trading_times: string }) => Promise<unknown>;
};

/**
 * A connection failure is retryable only while the shared WebSocket is being
 * replaced or reconnected. API errors and timeouts are not retried.
 */
class TradingTimesConnectionError extends Error {
    constructor(
        message: string,
        readonly api: DerivApi,
        readonly connection: DerivConnection
    ) {
        super(message);
        this.name = 'TradingTimesConnectionError';
    }
}

class TradingTimesService {
    private trading_times_cache: CachedTradingTimes | null = null;
    private cache_expiry: number = 0;
    private in_flight_fetch: Promise<CachedTradingTimes> | null = null;
    private readonly CACHE_DURATION_MS = 5 * 60 * 1000; // 5 minutes
    private readonly FETCH_TIMEOUT_MS = 10000; // 10 seconds

    /**
     * Get trading times data with caching.
     * Concurrent callers share one in-flight request instead of opening duplicate
     * WebSocket requests while the previous response is still pending.
     */
    async getTradingTimes(): Promise<CachedTradingTimes> {
        // Return cached data if still valid
        const cached_trading_times = this.trading_times_cache;
        if (cached_trading_times && this.isCacheValid()) {
            return cached_trading_times;
        }

        if (!this.in_flight_fetch) {
            this.in_flight_fetch = this.fetchAndCacheTradingTimes().finally(() => {
                this.in_flight_fetch = null;
            });
        }

        try {
            return await this.in_flight_fetch;
        } catch (error) {
            console.error('Failed to fetch trading times:', error);
            throw error;
        }
    }

    private async fetchAndCacheTradingTimes(): Promise<CachedTradingTimes> {
        const trading_times = await this.fetchTradingTimes();

        if (!trading_times?.markets || !Array.isArray(trading_times.markets)) {
            throw new Error('Invalid trading times data structure received from API');
        }

        // Translate any API-returned category names
        const translated_trading_times = activeSymbolCategorizationService.translateTradingTimesData(trading_times);

        this.trading_times_cache = translated_trading_times;
        this.cache_expiry = Date.now() + this.CACHE_DURATION_MS;

        return translated_trading_times;
    }

    /**
     * Fetch trading times from the existing shared Deriv API instance.
     * The request is only sent after the socket is open, and a single bounded
     * retry is allowed when the shared socket is replaced or reconnected.
     */
    private async fetchTradingTimes(): Promise<CachedTradingTimes> {
        const deadline = Date.now() + this.FETCH_TIMEOUT_MS;
        const request_date = new Date().toISOString().split('T')[0];

        try {
            for (let attempt = 0; attempt < 2; attempt++) {
                const api = api_base.api as unknown as DerivApi | null;

                if (!api) {
                    throw new Error('API connection not available for fetching trading times');
                }

                try {
                    await this.waitForOpenConnection(api, deadline);

                    const api_result = await this.sendTradingTimesRequest(api, request_date, deadline);
                    const { trading_times, error } = api_result;

                    if (error && Object.keys(error).length > 0) {
                        throw new Error(`Trading times API error: ${error.message || 'Unknown error'}`);
                    }

                    if (!trading_times?.markets || !Array.isArray(trading_times.markets)) {
                        throw new Error('Invalid trading times data structure received from API');
                    }

                    return trading_times;
                } catch (error) {
                    if (!(error instanceof TradingTimesConnectionError)) {
                        throw error;
                    }

                    const current_api = api_base.api as unknown as DerivApi | null;
                    const connection_changed = current_api === api && api.connection !== error.connection;
                    const api_changed = current_api !== null && current_api !== api;

                    // Trading times is a read-only request, so one retry is safe.
                    // Never loop while the same socket remains closed.
                    if (attempt === 0 && Date.now() < deadline && (connection_changed || api_changed)) {
                        continue;
                    }

                    throw error;
                }
            }

            throw new Error('Trading times fetch failed');
        } catch (error) {
            console.error('Failed to fetch trading times from API:', error);
            throw error;
        }
    }

    /**
     * Wait for the current shared WebSocket to open without creating a new one.
     * Rejects immediately if the socket is already closed instead of waiting for
     * the full request timeout.
     */
    private waitForOpenConnection(api: DerivApi, deadline: number): Promise<void> {
        const connection = api.connection;

        if (!connection) {
            return Promise.reject(new Error('API WebSocket connection not available for fetching trading times'));
        }

        const initial_state = Number(connection.readyState);
        if (initial_state === WEBSOCKET_OPEN) {
            return Promise.resolve();
        }

        if (initial_state === WEBSOCKET_CLOSING || initial_state === WEBSOCKET_CLOSED) {
            return Promise.reject(
                new TradingTimesConnectionError(
                    'API WebSocket is closed before fetching trading times',
                    api,
                    connection
                )
            );
        }

        if (initial_state !== WEBSOCKET_CONNECTING) {
            return Promise.reject(new Error(`Unexpected WebSocket state while fetching trading times: ${initial_state}`));
        }

        const remaining_ms = deadline - Date.now();
        if (remaining_ms <= 0) {
            return Promise.reject(new Error('Trading times fetch timeout'));
        }

        return new Promise((resolve, reject) => {
            let settled = false;
            let timer: ReturnType<typeof setTimeout> | undefined;

            const cleanup = () => {
                if (timer) clearTimeout(timer);
                connection.removeEventListener('open', on_open);
                connection.removeEventListener('close', on_close);
                connection.removeEventListener('error', on_error);
            };

            const settle = (callback: () => void) => {
                if (settled) return;
                settled = true;
                cleanup();
                callback();
            };

            const on_open = () => settle(resolve);
            const on_close = () =>
                settle(() =>
                    reject(
                        new TradingTimesConnectionError(
                            'API WebSocket closed before fetching trading times',
                            api,
                            connection
                        )
                    )
                );
            const on_error = () =>
                settle(() =>
                    reject(
                        new TradingTimesConnectionError(
                            'API WebSocket error before fetching trading times',
                            api,
                            connection
                        )
                    )
                );

            connection.addEventListener('open', on_open);
            connection.addEventListener('close', on_close);
            connection.addEventListener('error', on_error);

            timer = setTimeout(() => settle(() => reject(new Error('Trading times fetch timeout'))), remaining_ms);

            // Re-check after listeners are attached so an open/close during setup
            // cannot be missed.
            const current_state = Number(connection.readyState);
            if (current_state === WEBSOCKET_OPEN) {
                settle(resolve);
            } else if (current_state === WEBSOCKET_CLOSING || current_state === WEBSOCKET_CLOSED) {
                on_close();
            }
        });
    }

    /**
     * Send the read-only trading_times request on the already-open socket.
     * A close/error rejects the caller immediately and all listeners/timers are
     * removed on every completion path.
     */
    private sendTradingTimesRequest(
        api: DerivApi,
        request_date: string,
        deadline: number
    ): Promise<TradingTimesApiResponse> {
        const connection = api.connection;

        if (!connection) {
            return Promise.reject(new Error('API WebSocket connection not available for fetching trading times'));
        }

        const remaining_ms = deadline - Date.now();
        if (remaining_ms <= 0) {
            return Promise.reject(new Error('Trading times fetch timeout'));
        }

        return new Promise((resolve, reject) => {
            let settled = false;
            let timer: ReturnType<typeof setTimeout> | undefined;

            const cleanup = () => {
                if (timer) clearTimeout(timer);
                connection.removeEventListener('close', on_close);
                connection.removeEventListener('error', on_error);
            };

            const settle = (callback: () => void) => {
                if (settled) return;
                settled = true;
                cleanup();
                callback();
            };

            const on_close = () =>
                settle(() =>
                    reject(
                        new TradingTimesConnectionError(
                            'API WebSocket closed while fetching trading times',
                            api,
                            connection
                        )
                    )
                );
            const on_error = () =>
                settle(() =>
                    reject(
                        new TradingTimesConnectionError(
                            'API WebSocket error while fetching trading times',
                            api,
                            connection
                        )
                    )
                );

            connection.addEventListener('close', on_close);
            connection.addEventListener('error', on_error);
            timer = setTimeout(() => settle(() => reject(new Error('Trading times fetch timeout'))), remaining_ms);

            // Do not hand the request to a socket that has already gone away.
            if (Number(connection.readyState) !== WEBSOCKET_OPEN) {
                settle(() =>
                    reject(
                        new TradingTimesConnectionError(
                            'API WebSocket is not open while fetching trading times',
                            api,
                            connection
                        )
                    )
                );
                return;
            }

            let response_promise: Promise<unknown>;
            try {
                response_promise = Promise.resolve(api.send({ trading_times: request_date }));
            } catch (error) {
                settle(() => reject(error));
                return;
            }

            response_promise.then(
                response => settle(() => resolve(response as TradingTimesApiResponse)),
                error => settle(() => reject(error))
            );
        });
    }

    /**
     * Clear cached trading times data
     */
    clearCache(): void {
        this.trading_times_cache = null;
        this.cache_expiry = 0;
    }

    /**
     * Check if cache is valid
     */
    isCacheValid(): boolean {
        return this.trading_times_cache !== null && Date.now() < this.cache_expiry;
    }
}

// Export singleton instance
export const tradingTimesService = new TradingTimesService();
