type BotMarketSelection = {
    market: string;
    submarket: string;
    symbol: string;
};

type ActiveSymbolsService = {
    active_symbols?: Array<{
        symbol?: string;
        underlying_symbol?: string;
    }>;
    getAllSymbols: (shouldBeOpen?: boolean) => Array<{
        market: string;
        submarket: string;
        symbol: string;
    }>;
    getMarketDropdownOptions: () => Array<[string, string]>;
    getSubmarketDropdownOptions: (market: string) => Array<[string, string]>;
    getSymbolDropdownOptions: (submarket: string) => Array<[string, string]>;
};

type SyncResult =
    | { status: 'updated' | 'unchanged' }
    | { status: 'skipped'; reason: string };

const containsValue = (options: Array<[string, string]>, value: string) =>
    options.some(([, optionValue]) => optionValue === value);

export const resolveBotMarketSelection = (
    instrument: string,
    activeSymbols: ActiveSymbolsService
): BotMarketSelection | undefined => {
    const instrumentRecords =
        activeSymbols.active_symbols?.filter(
            item => item.symbol === instrument || item.underlying_symbol === instrument
        ) ?? [];
    if (instrumentRecords.length !== 1) return undefined;

    const instrumentRecord = instrumentRecords[0];
    const aliases = new Set(
        [instrumentRecord.symbol, instrumentRecord.underlying_symbol].filter(
            (value): value is string => Boolean(value)
        )
    );
    const botSelections = activeSymbols.getAllSymbols(false).filter(selection => aliases.has(selection.symbol));

    if (botSelections.length !== 1) return undefined;

    const selection = botSelections[0];
    if (!selection.market || !selection.submarket || !selection.symbol) return undefined;
    if (!containsValue(activeSymbols.getMarketDropdownOptions(), selection.market)) return undefined;
    if (!containsValue(activeSymbols.getSubmarketDropdownOptions(selection.market), selection.submarket)) {
        return undefined;
    }
    if (!containsValue(activeSymbols.getSymbolDropdownOptions(selection.submarket), selection.symbol)) {
        return undefined;
    }

    return {
        market: selection.market,
        submarket: selection.submarket,
        symbol: selection.symbol,
    };
};

export const syncLoadedBotMarket = ({
    instrument,
    activeSymbols,
    isBotRunning,
    isPreview,
}: {
    instrument: string;
    activeSymbols?: ActiveSymbolsService;
    isBotRunning: boolean;
    isPreview: boolean;
}): SyncResult => {
    if (isPreview) return { status: 'skipped', reason: 'Bot previews are not synchronized.' };
    const Blockly = (window as any).Blockly;
    const workspace = Blockly?.derivWorkspace;
    if (!workspace || workspace.options?.readOnly) {
        return { status: 'skipped', reason: 'No editable active bot workspace is available.' };
    }
    if (isBotRunning) return { status: 'skipped', reason: 'Stop the bot before synchronizing its market.' };
    if (!activeSymbols) return { status: 'skipped', reason: 'Bot market data is not ready.' };

    const selection = resolveBotMarketSelection(instrument, activeSymbols);
    if (!selection) return { status: 'skipped', reason: 'This instrument has no supported bot market mapping.' };

    const marketBlocks = workspace
        .getAllBlocks(false)
        .filter((block: any) => block.type === 'trade_definition_market');
    if (marketBlocks.length !== 1) {
        return { status: 'skipped', reason: 'The active workspace does not have one unique market block.' };
    }

    const block = marketBlocks[0];
    const marketField = block.getField('MARKET_LIST');
    const submarketField = block.getField('SUBMARKET_LIST');
    const symbolField = block.getField('SYMBOL_LIST');
    if (
        !marketField?.updateOptions ||
        !submarketField?.updateOptions ||
        !symbolField?.updateOptions ||
        !Blockly?.Events?.BlockChange ||
        !Blockly?.Events?.fire
    ) {
        return { status: 'skipped', reason: 'The active bot market fields are not ready.' };
    }

    const previousSymbol = symbolField.getValue();
    const isUnchanged =
        marketField.getValue() === selection.market &&
        submarketField.getValue() === selection.submarket &&
        previousSymbol === selection.symbol;
    if (isUnchanged) return { status: 'unchanged' };

    marketField.updateOptions(activeSymbols.getMarketDropdownOptions(), {
        default_value: selection.market,
        should_pretend_empty: true,
        should_trigger_event: false,
    });
    submarketField.updateOptions(activeSymbols.getSubmarketDropdownOptions(selection.market), {
        default_value: selection.submarket,
        should_pretend_empty: true,
        should_trigger_event: false,
    });
    symbolField.updateOptions(activeSymbols.getSymbolDropdownOptions(selection.submarket), {
        default_value: selection.symbol,
        should_pretend_empty: true,
        should_trigger_event: false,
    });

    // Dispatch one coherent symbol change after all dependent fields are valid.
    // Existing Blockly listeners update the chart and stopped-bot tick monitor.
    const event = new Blockly.Events.BlockChange(
        block,
        'field',
        'SYMBOL_LIST',
        previousSymbol,
        selection.symbol
    );
    event.recordUndo = false;
    event.group = `analysis-market-sync-${Date.now()}`;
    Blockly.Events.fire(event);

    return { status: 'updated' };
};
