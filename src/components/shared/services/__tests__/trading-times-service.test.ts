import { api_base } from '../../../../external/bot-skeleton/services/api/api-base';
import { activeSymbolCategorizationService } from '../../../../services/active-symbol-categorization.service';
import { tradingTimesService } from '../trading-times-service';

jest.mock('../../../../external/bot-skeleton/services/api/api-base', () => ({
    api_base: { api: null },
}));

jest.mock('../../../../services/active-symbol-categorization.service', () => ({
    activeSymbolCategorizationService: {
        translateTradingTimesData: jest.fn((data: unknown) => data),
    },
}));

const WEBSOCKET_CONNECTING = 0;
const WEBSOCKET_OPEN = 1;
const WEBSOCKET_CLOSED = 3;

const MARKET_RESPONSE = {
    trading_times: {
        markets: [
            {
                name: 'Forex',
                submarkets: [{ name: 'Major Pairs', symbols: [{ symbol: 'frxEURUSD', display_name: 'EUR/USD' }] }],
            },
        ],
    },
};

type Listener = () => void;

class FakeConnection {
    readyState: number;
    readonly listeners = new Map<string, Set<Listener>>();

    constructor(readyState: number) {
        this.readyState = readyState;
    }

    addEventListener = jest.fn((event: string, listener: Listener) => {
        if (!this.listeners.has(event)) {
            this.listeners.set(event, new Set());
        }
        this.listeners.get(event)?.add(listener);
    });

    removeEventListener = jest.fn((event: string, listener: Listener) => {
        this.listeners.get(event)?.delete(listener);
    });

    emit(event: string) {
        for (const listener of [...(this.listeners.get(event) ?? [])]) {
            listener();
        }
    }

    listenerCount(event: string) {
        return this.listeners.get(event)?.size ?? 0;
    }
}

const setApi = (connection: FakeConnection, send: jest.Mock) => {
    (api_base as unknown as { api: unknown }).api = { connection, send };
    return { connection, send };
};

const flushMicrotasks = async () => {
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();
};

describe('tradingTimesService connection handling', () => {
    const translateMock = activeSymbolCategorizationService.translateTradingTimesData as jest.Mock;

    beforeEach(() => {
        jest.useFakeTimers();
        jest.setSystemTime(new Date('2026-12-14T09:00:00.000Z'));
        jest.spyOn(console, 'error').mockImplementation(() => undefined);
        jest.spyOn(console, 'warn').mockImplementation(() => undefined);
        translateMock.mockReset();
        translateMock.mockImplementation((data: unknown) => data);
        (api_base as unknown as { api: unknown }).api = null;
        tradingTimesService.clearCache();
    });

    afterEach(() => {
        jest.useRealTimers();
        jest.restoreAllMocks();
    });

    it('waits for the shared socket to open instead of sending while connecting', async () => {
        const connection = new FakeConnection(WEBSOCKET_CONNECTING);
        const send = jest.fn().mockResolvedValue(MARKET_RESPONSE);
        setApi(connection, send);

        const fetch = tradingTimesService.getTradingTimes();
        await flushMicrotasks();

        expect(send).not.toHaveBeenCalled();
        expect(connection.listenerCount('open')).toBe(1);

        connection.readyState = WEBSOCKET_OPEN;
        connection.emit('open');

        await expect(fetch).resolves.toEqual(MARKET_RESPONSE.trading_times);
        expect(send).toHaveBeenCalledWith({ trading_times: '2026-12-14' });
        expect(connection.listenerCount('open')).toBe(0);
        expect(connection.listenerCount('close')).toBe(0);
        expect(connection.listenerCount('error')).toBe(0);
        expect(jest.getTimerCount()).toBe(0);
    });

    it('rejects a connecting socket that errors before opening and cleans up', async () => {
        const connection = new FakeConnection(WEBSOCKET_CONNECTING);
        const send = jest.fn();
        setApi(connection, send);

        const fetch = tradingTimesService.getTradingTimes();
        await flushMicrotasks();
        expect(send).not.toHaveBeenCalled();
        expect(connection.listenerCount('open')).toBe(1);
        expect(connection.listenerCount('close')).toBe(1);
        expect(connection.listenerCount('error')).toBe(1);

        connection.emit('error');

        await expect(fetch).rejects.toThrow('API WebSocket error before fetching trading times');
        expect(send).not.toHaveBeenCalled();
        expect(connection.listenerCount('open')).toBe(0);
        expect(connection.listenerCount('close')).toBe(0);
        expect(connection.listenerCount('error')).toBe(0);
        expect(jest.getTimerCount()).toBe(0);
    });

    it('rejects immediately when the shared socket is already closed and never sends', async () => {
        const connection = new FakeConnection(WEBSOCKET_CLOSED);
        const send = jest.fn();
        setApi(connection, send);

        await expect(tradingTimesService.getTradingTimes()).rejects.toThrow(
            'API WebSocket is closed before fetching trading times'
        );

        expect(send).not.toHaveBeenCalled();
        expect(jest.getTimerCount()).toBe(0);
    });

    it('rejects a pending request as soon as the socket closes and cleans up its timer/listeners', async () => {
        const connection = new FakeConnection(WEBSOCKET_OPEN);
        const send = jest.fn(() => new Promise(() => undefined));
        setApi(connection, send);

        const fetch = tradingTimesService.getTradingTimes();
        await flushMicrotasks();

        expect(send).toHaveBeenCalledTimes(1);

        connection.readyState = WEBSOCKET_CLOSED;
        connection.emit('close');

        await expect(fetch).rejects.toThrow('API WebSocket closed while fetching trading times');
        expect(jest.getTimerCount()).toBe(0);
        expect(connection.listenerCount('close')).toBe(0);
        expect(connection.listenerCount('error')).toBe(0);
    });

    it('times out a non-responsive open socket, settles the caller, and clears the timer', async () => {
        const connection = new FakeConnection(WEBSOCKET_OPEN);
        const send = jest.fn(() => new Promise(() => undefined));
        setApi(connection, send);

        const fetch = tradingTimesService.getTradingTimes();
        await flushMicrotasks();
        expect(send).toHaveBeenCalledTimes(1);

        const rejection = expect(fetch).rejects.toThrow('Trading times fetch timeout');
        await jest.advanceTimersByTimeAsync(10000);
        await rejection;

        expect(jest.getTimerCount()).toBe(0);
        expect(connection.listenerCount('close')).toBe(0);
        expect(connection.listenerCount('error')).toBe(0);
    });

    it('shares one in-flight request between concurrent callers', async () => {
        const connection = new FakeConnection(WEBSOCKET_OPEN);
        let resolveSend: ((value: unknown) => void) | undefined;
        const send = jest.fn(
            () =>
                new Promise(resolve => {
                    resolveSend = resolve;
                })
        );
        setApi(connection, send);

        const first = tradingTimesService.getTradingTimes();
        const second = tradingTimesService.getTradingTimes();
        await flushMicrotasks();

        expect(send).toHaveBeenCalledTimes(1);

        resolveSend?.(MARKET_RESPONSE);
        const [first_result, second_result] = await Promise.all([first, second]);

        expect(first_result).toEqual(MARKET_RESPONSE.trading_times);
        expect(second_result).toBe(first_result);
        expect(translateMock).toHaveBeenCalledTimes(1);
        expect(jest.getTimerCount()).toBe(0);
    });

    it('caches successful data for five minutes and re-fetches after expiry', async () => {
        const connection = new FakeConnection(WEBSOCKET_OPEN);
        const send = jest.fn().mockResolvedValue(MARKET_RESPONSE);
        setApi(connection, send);

        await tradingTimesService.getTradingTimes();
        expect(send).toHaveBeenCalledTimes(1);
        expect(translateMock).toHaveBeenCalledTimes(1);
        expect(jest.getTimerCount()).toBe(0);

        await tradingTimesService.getTradingTimes();
        expect(send).toHaveBeenCalledTimes(1);

        jest.setSystemTime(Date.now() + 5 * 60 * 1000 + 1);
        await tradingTimesService.getTradingTimes();
        expect(send).toHaveBeenCalledTimes(2);
    });

    it('surfaces API errors and does not cache failed responses', async () => {
        const connection = new FakeConnection(WEBSOCKET_OPEN);
        const send = jest.fn().mockResolvedValue({ error: { code: 'InvalidRequest', message: 'bad date' } });
        setApi(connection, send);

        await expect(tradingTimesService.getTradingTimes()).rejects.toThrow('Trading times API error: bad date');
        expect(tradingTimesService.isCacheValid()).toBe(false);

        await expect(tradingTimesService.getTradingTimes()).rejects.toThrow('Trading times API error: bad date');
        expect(send).toHaveBeenCalledTimes(2);
    });

    it('retries once when the shared API instance is replaced during connection setup', async () => {
        const closed_connection = new FakeConnection(WEBSOCKET_CLOSED);
        setApi(closed_connection, jest.fn());

        const replacement_connection = new FakeConnection(WEBSOCKET_OPEN);
        const replacement_send = jest.fn().mockResolvedValue(MARKET_RESPONSE);

        const fetch = tradingTimesService.getTradingTimes();
        setApi(replacement_connection, replacement_send);

        await expect(fetch).resolves.toEqual(MARKET_RESPONSE.trading_times);
        expect(replacement_send).toHaveBeenCalledTimes(1);
        expect(replacement_send).toHaveBeenCalledWith({ trading_times: '2026-12-14' });
    });

    it('never retries the same closed socket and preserves fallback availability', async () => {
        const connection = new FakeConnection(WEBSOCKET_CLOSED);
        const send = jest.fn();
        setApi(connection, send);

        await expect(tradingTimesService.getTradingTimes()).rejects.toThrow(
            'API WebSocket is closed before fetching trading times'
        );
        expect(send).not.toHaveBeenCalled();
        expect(tradingTimesService.isCacheValid()).toBe(false);
    });
});
