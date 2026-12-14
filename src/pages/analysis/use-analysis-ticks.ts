import { useEffect, useState } from 'react';
import { api_base } from '@/external/bot-skeleton/services/api/api-base';

type TickData = {
    digit: number;
    quote: string;
    epoch: number;
    market: string;
    receivedAt: number;
};

const STORAGE_KEY = 'd_circles_global_ticks';
const MAX_STORED_TICKS_PER_MARKET = 5000;

const clampTickCount = (value: number) =>
    Math.min(5000, Math.max(100, Number.isFinite(value) ? Math.floor(value) : 1000));

const readStoredTicks = (): TickData[] => {
    try {
        if (typeof localStorage === 'undefined') return [];

        const saved = localStorage.getItem(STORAGE_KEY);
        if (!saved) return [];

        const parsed = JSON.parse(saved);
        if (!Array.isArray(parsed)) return [];

        return parsed
            .filter(
                tick =>
                    tick &&
                    Number.isInteger(Number(tick.digit)) &&
                    Number(tick.digit) >= 0 &&
                    Number(tick.digit) <= 9 &&
                    Number.isFinite(Number(tick.epoch)) &&
                    typeof tick.market === 'string' &&
                    typeof tick.quote === 'string'
            )
            .map(tick => ({
                digit: Number(tick.digit),
                quote: tick.quote,
                epoch: Number(tick.epoch),
                market: tick.market,
                receivedAt: Number(tick.receivedAt) || 0,
            }));
    } catch (error) {
        console.error('ANALYSIS TOOL CACHE LOAD ERROR', error);
        return [];
    }
};

const mergeTicks = (existing: TickData[], incoming: TickData[]): TickData[] => {
    const uniqueTicks = new Map<string, TickData>();

    [...existing, ...incoming].forEach(tick => {
        const key = `${tick.market}|${tick.epoch}|${tick.quote}`;
        const previous = uniqueTicks.get(key);

        // Keep the original receipt time when history and live data overlap.
        uniqueTicks.set(
            key,
            previous
                ? {
                      ...tick,
                      receivedAt: previous.receivedAt || tick.receivedAt,
                  }
                : tick
        );
    });

    const grouped: Record<string, TickData[]> = {};

    uniqueTicks.forEach(tick => {
        if (!grouped[tick.market]) grouped[tick.market] = [];
        grouped[tick.market].push(tick);
    });

    return Object.values(grouped)
        .flatMap(marketTicks =>
            marketTicks
                .sort((a, b) => a.epoch - b.epoch)
                .slice(-MAX_STORED_TICKS_PER_MARKET)
        )
        .sort((a, b) => a.epoch - b.epoch);
};

const getLastDigit = (quote: string, precision?: number): number => {
    const numericQuote = Number(quote);

    if (!Number.isFinite(numericQuote)) return 0;

    const decimalPlaces =
        Number.isInteger(precision) && Number(precision) >= 0
            ? Number(precision)
            : Math.max(0, (quote.split('.')[1] || '').length);

    const formattedQuote = numericQuote.toFixed(decimalPlaces);
    const digitsOnly = formattedQuote.replace(/\D/g, '');

    return Number(digitsOnly.slice(-1)) || 0;
};

export const useAnalysisTicks = (
    market: string,
    analysisTicks: number = 1000
) => {
    const tickLimit = clampTickCount(analysisTicks);

    const [ticks, setTicks] = useState<TickData[]>(readStoredTicks);

    // Persist the retained per-market history independently of the selected window.
    useEffect(() => {
        try {
            localStorage.setItem(STORAGE_KEY, JSON.stringify(ticks));
        } catch (error) {
            console.error('ANALYSIS TOOL CACHE SAVE ERROR', error);
        }
    }, [ticks]);

    useEffect(() => {
        if (!market) return;

        let interval: ReturnType<typeof setInterval> | undefined;
        let subscription: { unsubscribe: () => void } | undefined;
        let subscriptionId: string | undefined;
        const pendingTickMessages: any[] = [];
        let active = true;
        let started = false;

        const activeMarket = market === 'GLOBAL' ? 'R_100' : market;

        const addTicks = (incoming: TickData[]) => {
            if (!active || incoming.length === 0) return;

            setTicks(previous => mergeTicks(previous, incoming));
        };

        const start = () => {
            const api = api_base?.api;

            if (!api || started) return false;

            started = true;

            const configuredPrecision = Number(
                api_base.pip_sizes?.[activeMarket]
            );

            const handleTickMessage = (data: any) => {
                const tick = data?.tick;
                if (!active || !tick || tick.symbol !== activeMarket) return;
                if (data.subscription?.id !== subscriptionId) return;

                const quote = String(tick.quote);
                const precision =
                    Number.isInteger(Number(tick.pip_size)) &&
                    Number(tick.pip_size) >= 0
                        ? Number(tick.pip_size)
                        : configuredPrecision;
                addTicks([
                    {
                        digit: getLastDigit(quote, precision),
                        quote,
                        epoch: Number(tick.epoch),
                        market: activeMarket,
                        receivedAt: Date.now(),
                    },
                ]);
            };

            // Listen before requesting the subscription so the first tick is not missed.
            subscription = api.onMessage().subscribe(({ data }: any) => {
                if (!active || !data || data.msg_type !== 'tick') return;
                if (!subscriptionId) {
                    if (data.tick?.symbol === activeMarket && data.subscription?.id) {
                        pendingTickMessages.push(data);
                        if (pendingTickMessages.length > 20) pendingTickMessages.shift();
                    }
                    return;
                }
                handleTickMessage(data);
            });

            // Request the selected history window. This does not delete older
            // retained history from other markets or from the local cache.
            Promise.resolve(
                api.send({
                    ticks_history: activeMarket,
                    count: tickLimit,
                    end: 'latest',
                    style: 'ticks',
                })
            )
                .then((response: any) => {
                    if (!active || response?.error) return;

                    const prices = response?.history?.prices;
                    const times = response?.history?.times;

                    if (!Array.isArray(prices) || !Array.isArray(times)) return;

                    const receivedAt = Date.now();

                    const historicalTicks: TickData[] = prices
                        .map((price: number | string, index: number) => {
                            const epoch = Number(times[index]);
                            const quote = String(price);

                            if (!Number.isFinite(epoch) || !Number.isFinite(Number(price))) {
                                return null;
                            }

                            return {
                                digit: getLastDigit(quote, configuredPrecision),
                                quote,
                                epoch,
                                market: activeMarket,
                                receivedAt,
                            };
                        })
                        .filter((tick: TickData | null): tick is TickData => tick !== null);

                    addTicks(historicalTicks);
                })
                .catch((error: unknown) => {
                    if (active) {
                        console.error('ANALYSIS TOOL HISTORY REQUEST ERROR', error);
                    }
                });

            // Subscribe only to the selected market on the existing API connection.
            Promise.resolve(
                api.send({
                    ticks: activeMarket,
                    subscribe: 1,
                })
            ).then((response: any) => {
                const id = response?.subscription?.id;
                if (!id) return;
                if (active) {
                    subscriptionId = id;
                    pendingTickMessages
                        .filter(data => data.subscription?.id === id)
                        .forEach(handleTickMessage);
                    pendingTickMessages.length = 0;
                } else {
                    // The component may unmount before the subscribe response arrives.
                    api.send({ forget: id });
                }
            }).catch((error: unknown) => {
                if (active) {
                    console.error('ANALYSIS TOOL SUBSCRIPTION ERROR', error);
                }
            });

            return true;
        };

        interval = setInterval(() => {
            if (start() && interval) {
                clearInterval(interval);
                interval = undefined;
            }
        }, 1000);

        // Try immediately as well; the interval handles an API that is not ready yet.
        if (start() && interval) {
            clearInterval(interval);
            interval = undefined;
        }

        return () => {
            active = false;

            if (interval) clearInterval(interval);

            subscription?.unsubscribe();

            // Forget only this hook's subscription, never all tick subscriptions.
            if (subscriptionId && api_base?.api) {
                try {
                    api_base.api.send({ forget: subscriptionId });
                } catch (error) {
                    console.warn('ANALYSIS TOOL SUBSCRIPTION CLEANUP ERROR', error);
                }
            }
        };
    }, [market, tickLimit]);

    const marketTicks =
        market === 'GLOBAL'
            ? ticks
            : ticks.filter(tick => tick.market === market);

    return marketTicks.slice(-tickLimit);
};
