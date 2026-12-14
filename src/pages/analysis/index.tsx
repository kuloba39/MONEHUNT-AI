import { useState, useEffect } from 'react';
import { useStore } from '@/hooks/useStore';
import ApiHelpers from '@/external/bot-skeleton/services/api/api-helpers';
import { api_base } from '@/external/bot-skeleton/services/api/api-base';
import './analysis.scss';
import { useAnalysisTicks } from './use-analysis-ticks';
import { syncLoadedBotMarket } from './sync-loaded-bot-market';

const TICK_COUNT_STORAGE_KEY = 'analysis_tool_tick_count';

const clampTickCount = (value: number) =>
    Math.min(5000, Math.max(100, Math.floor(value)));

const formatLocalTime = (timestamp?: number) => {
    if (!timestamp || !Number.isFinite(timestamp)) return 'Waiting...';
    return new Date(timestamp).toLocaleTimeString();
};

const formatLocalDateTime = (timestamp?: number) => {
    if (!timestamp || !Number.isFinite(timestamp)) return 'Waiting...';
    return new Date(timestamp).toLocaleString();
};

type AnalysisProps = {
    syncLoadedBotMarketEnabled: boolean;
    onSyncLoadedBotMarketChange: (enabled: boolean) => void;
    isPreviewMode: boolean;
};

const Analysis = ({
    syncLoadedBotMarketEnabled,
    onSyncLoadedBotMarketChange,
    isPreviewMode,
}: AnalysisProps) => {
    const { run_panel, dbot } = useStore();
    const [syncMessage, setSyncMessage] = useState('');
    const [localTime, setLocalTime] = useState(new Date());

    useEffect(() => {
        const timer = setInterval(() => setLocalTime(new Date()), 1000);
        return () => clearInterval(timer);
    }, []);

    const [analysisTickCount, setAnalysisTickCount] = useState(() => {
        try {
            const saved = Number(localStorage.getItem(TICK_COUNT_STORAGE_KEY));
            return Number.isFinite(saved) && saved >= 100 && saved <= 5000
                ? clampTickCount(saved)
                : 1000;
        } catch {
            return 1000;
        }
    });

    useEffect(() => {
        try {
            localStorage.setItem(
                TICK_COUNT_STORAGE_KEY,
                String(analysisTickCount)
            );
        } catch (error) {
            console.warn('ANALYSIS TOOL PREFERENCE SAVE ERROR', error);
        }
    }, [analysisTickCount]);

    const [market, setMarket] = useState('R_100');

    const ticks = useAnalysisTicks(market, analysisTickCount);
    const lastTick = ticks[ticks.length - 1];

    const analysisDigits = ticks
        .slice(-analysisTickCount)
        .map(tick => tick.digit);

    const recentTicks = ticks.slice(-10);

    const digitStats = Array.from({ length: 10 }, (_, digit) => {
        const count = analysisDigits.filter(value => value === digit).length;
        const percent = analysisDigits.length
            ? (count / analysisDigits.length) * 100
            : 0;

        return { digit, count, percent };
    });

    // RED = least, YELLOW = second least, BLUE = second most, GREEN = most.
    const rankedDigits = [...digitStats].sort(
        (a, b) => a.count - b.count || a.digit - b.digit
    );

    const leastDigit = rankedDigits[0]?.digit;
    const secondLeastDigit = rankedDigits[1]?.digit;
    const secondMostDigit = rankedDigits[8]?.digit;
    const mostDigit = rankedDigits[9]?.digit;

    const getDigitClass = (digit: number) => {
        if (digit === leastDigit) return 'red';
        if (digit === secondLeastDigit) return 'yellow';
        if (digit === secondMostDigit) return 'blue';
        if (digit === mostDigit) return 'green';
        return 'neutral';
    };

    const handleTickCountChange = (value: string) => {
        if (value.trim() === '') return;

        const parsed = Number(value);
        if (!Number.isFinite(parsed)) return;

        setAnalysisTickCount(clampTickCount(parsed));
    };

    const handleMarketChange = (instrument: string) => {
        setMarket(instrument);
        setSyncMessage('');

        if (!syncLoadedBotMarketEnabled) return;

        const result = syncLoadedBotMarket({
            instrument,
            activeSymbols: ApiHelpers.instance?.active_symbols,
            isBotRunning:
                run_panel.is_running ||
                run_panel.has_open_contract ||
                api_base.is_running ||
                dbot.is_bot_running,
            isPreview: isPreviewMode,
        });

        if (result.status === 'skipped') setSyncMessage(result.reason);
    };

    return (
        <div className="analysis-page">
            <h1>Analysis Tool</h1>

            <div className="analysis-controls">
                <div className="market-box">
                    <label htmlFor="analysis-market">Market</label>
                    <select
                        id="analysis-market"
                        value={market}
                        onChange={event => handleMarketChange(event.target.value)}
                    >
                        <option value="R_10">Volatility 10 Index</option>
                        <option value="R_25">Volatility 25 Index</option>
                        <option value="R_50">Volatility 50 Index</option>
                        <option value="R_75">Volatility 75 Index</option>
                        <option value="R_100">Volatility 100 Index</option>
                        <option value="1HZ10V">Volatility 10 (1s)</option>
                        <option value="1HZ25V">Volatility 25 (1s)</option>
                        <option value="1HZ50V">Volatility 50 (1s)</option>
                        <option value="1HZ75V">Volatility 75 (1s)</option>
                        <option value="1HZ100V">Volatility 100 (1s)</option>
                        <option value="BOOM500">Boom 500</option>
                        <option value="BOOM1000">Boom 1000</option>
                        <option value="CRASH500">Crash 500</option>
                        <option value="CRASH1000">Crash 1000</option>
                    </select>
                    <label className="analysis-sync-toggle" htmlFor="analysis-sync-loaded-bot-market">
                        <span>Sync Loaded Bot Market</span>
                        <input
                            id="analysis-sync-loaded-bot-market"
                            type="checkbox"
                            role="switch"
                            checked={syncLoadedBotMarketEnabled}
                            onChange={event => onSyncLoadedBotMarketChange(event.target.checked)}
                        />
                        <span className="analysis-sync-toggle__state">
                            {syncLoadedBotMarketEnabled ? 'ON' : 'OFF'}
                        </span>
                    </label>
                    {syncMessage && (
                        <small className="analysis-sync-message" role="status">
                            {syncMessage}
                        </small>
                    )}
                </div>

                <div className="tick-count-box">
                    <label htmlFor="analysis-tick-count">
                        Analysis Tick Window
                    </label>
                    <input
                        id="analysis-tick-count"
                        type="number"
                        min={100}
                        max={5000}
                        step={100}
                        value={analysisTickCount}
                        onChange={event =>
                            handleTickCountChange(event.target.value)
                        }
                    />
                    <small>Minimum 100 · Maximum 5,000</small>
                </div>
            </div>

            <div className="d-hub">
                <div className="hub-circle">
                    <div className="hub-letter">D</div>
                    <strong>{analysisDigits.length}</strong>
                    <small>ANALYSIS TICKS</small>
                </div>

                <div className="last-tick-bar">
                    LAST TICK
                    {lastTick ? (
                        <div className="last-tick-content">
                            <div className="quote-box">
                                <span>{lastTick.quote}</span>
                                <small>QUOTE</small>
                            </div>

                            <div className="digit-box">
                                <span>{lastTick.digit}</span>
                                <small>DIGIT</small>
                            </div>
                        </div>
                    ) : (
                        <div>Waiting for market data...</div>
                    )}
                </div>
            </div>

            <div className="circles">
                {digitStats.map(item => (
                    <div
                        key={item.digit}
                        className={`circle ${getDigitClass(item.digit)}`}
                    >
                        <div className="digit">{item.digit}</div>
                        <div className="count">{item.count}</div>
                        <div className="percent">
                            {item.percent.toFixed(1)}%
                        </div>
                    </div>
                ))}
            </div>

            <h2>RECENT DIGITS</h2>

            <div className="history">
                {recentTicks.map((tick, index) => (
                    <span
                        key={`${tick.market}-${tick.epoch}-${index}`}
                        className={getDigitClass(tick.digit)}
                        title={`Market time: ${formatLocalDateTime(
                            tick.epoch * 1000
                        )} | Received: ${formatLocalDateTime(
                            tick.receivedAt
                        )}`}
                    >
                        {tick.digit}
                        <small>{formatLocalTime(tick.epoch * 1000)}</small>
                    </span>
                ))}
            </div>

            <div className="top-info">
                <div>
                    LOCAL TIME
                    <br />
                    {localTime.toLocaleTimeString()}
                </div>



                <div className="timestamp-info">
                    LAST TICK RECEIVED (LOCAL)
                    <strong>
                        {formatLocalDateTime(lastTick?.receivedAt)}
                    </strong>
                </div>

                <div className="timestamp-info">
                    LAST TICK MARKET TIME (LOCAL)
                    <strong>
                        {lastTick
                            ? formatLocalDateTime(lastTick.epoch * 1000)
                            : 'Waiting...'}
                    </strong>
                </div>

                <div className="timestamp-info">
                    LATEST DATA UPDATE
                    <strong>
                        {formatLocalTime(lastTick?.receivedAt)}
                    </strong>
                </div>
            </div>
        </div>
    );
};

export default Analysis;
