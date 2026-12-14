import { resolveBotMarketSelection, syncLoadedBotMarket } from '../sync-loaded-bot-market';

const instruments = [
    'R_10',
    'R_25',
    'R_50',
    'R_75',
    'R_100',
    '1HZ10V',
    '1HZ25V',
    '1HZ50V',
    '1HZ75V',
    '1HZ100V',
    'BOOM500',
    'BOOM1000',
    'CRASH500',
    'CRASH1000',
];

const makeActiveSymbols = (instrument: string, market = 'synthetic_index', submarket = 'derived') => {
    const selection = { market, submarket, symbol: instrument };
    return {
        active_symbols: [{ symbol: instrument }],
        getAllSymbols: jest.fn(() => [selection]),
        getMarketDropdownOptions: jest.fn(() => [['Synthetic Indices', market] as [string, string]]),
        getSubmarketDropdownOptions: jest.fn(() => [['Derived', submarket] as [string, string]]),
        getSymbolDropdownOptions: jest.fn(() => [[instrument, instrument] as [string, string]]),
    };
};

describe('loaded bot market synchronization', () => {
    it.each(instruments)('maps the supported Analysis instrument %s to bot dropdown values', instrument => {
        const activeSymbols = makeActiveSymbols(instrument);

        expect(resolveBotMarketSelection(instrument, activeSymbols)).toEqual({
            market: 'synthetic_index',
            submarket: 'derived',
            symbol: instrument,
        });
    });

    it('rejects ambiguous or unsupported mappings', () => {
        const activeSymbols = makeActiveSymbols('R_100');
        activeSymbols.active_symbols?.push({ symbol: 'R_100' });

        expect(resolveBotMarketSelection('R_100', activeSymbols)).toBeUndefined();
        expect(resolveBotMarketSelection('UNKNOWN', activeSymbols)).toBeUndefined();
    });

    it('updates the active stopped workspace in dependency order and emits one change event', () => {
        const activeSymbols = makeActiveSymbols('R_100');
        const updateOrder: string[] = [];
        const createField = (name: string, value: string) => ({
            value,
            getValue() {
                return this.value;
            },
            updateOptions(_options: unknown, { default_value }: { default_value: string }) {
                updateOrder.push(name);
                this.value = default_value;
            },
        });
        const fields = {
            MARKET_LIST: createField('market', 'forex'),
            SUBMARKET_LIST: createField('submarket', 'major_pairs'),
            SYMBOL_LIST: createField('symbol', 'frxEURUSD'),
        };
        const block = {
            type: 'trade_definition_market',
            getField: (name: keyof typeof fields) => fields[name],
        };
        const workspace = {
            options: { readOnly: false },
            getAllBlocks: () => [block],
        };
        const changeEvent = jest.fn();
        (window as any).Blockly = {
            derivWorkspace: workspace,
            Events: {
                BlockChange: class {
                    recordUndo = true;
                    group?: string;
                    constructor(...args: unknown[]) {
                        expect(args).toEqual([block, 'field', 'SYMBOL_LIST', 'frxEURUSD', 'R_100']);
                    }
                },
                fire: changeEvent,
            },
        };

        const result = syncLoadedBotMarket({
            instrument: 'R_100',
            activeSymbols,
            isBotRunning: false,
            isPreview: false,
        });

        expect(result).toEqual({ status: 'updated' });
        expect(updateOrder).toEqual(['market', 'submarket', 'symbol']);
        expect(changeEvent).toHaveBeenCalledTimes(1);
        expect(fields.MARKET_LIST.value).toBe('synthetic_index');
        expect(fields.SUBMARKET_LIST.value).toBe('derived');
        expect(fields.SYMBOL_LIST.value).toBe('R_100');
    });

    it('blocks running bots, previews, and missing active workspaces', () => {
        const workspace = { options: { readOnly: false }, getAllBlocks: jest.fn() };
        (window as any).Blockly = { derivWorkspace: workspace };
        const activeSymbols = makeActiveSymbols('R_100');
        const input = {
            instrument: 'R_100',
            activeSymbols,
            isBotRunning: true,
            isPreview: false,
        };

        expect(syncLoadedBotMarket(input).status).toBe('skipped');
        expect(syncLoadedBotMarket({ ...input, isBotRunning: false, isPreview: true }).status).toBe('skipped');
        (window as any).Blockly.derivWorkspace = null;
        expect(syncLoadedBotMarket({ ...input, isBotRunning: false }).status).toBe('skipped');
        expect(workspace.getAllBlocks).not.toHaveBeenCalled();
    });

    it('does not dispatch another event when the bot already has the mapped market', () => {
        const activeSymbols = makeActiveSymbols('R_100');
        const field = (value: string) => ({ getValue: () => value, updateOptions: jest.fn() });
        const block = {
            type: 'trade_definition_market',
            getField: (name: string) =>
                ({
                    MARKET_LIST: field('synthetic_index'),
                    SUBMARKET_LIST: field('derived'),
                    SYMBOL_LIST: field('R_100'),
                })[name],
        };
        const workspace = { options: { readOnly: false }, getAllBlocks: () => [block] };
        (window as any).Blockly = {
            derivWorkspace: workspace,
            Events: { BlockChange: class {}, fire: jest.fn() },
        };

        expect(
            syncLoadedBotMarket({
                instrument: 'R_100',
                activeSymbols,
                isBotRunning: false,
                isPreview: false,
            })
        ).toEqual({ status: 'unchanged' });
    });
});
