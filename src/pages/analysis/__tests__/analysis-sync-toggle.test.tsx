import { fireEvent, render, screen } from '@testing-library/react';
import Analysis from '../index';
import { syncLoadedBotMarket } from '../sync-loaded-bot-market';

jest.mock('@/hooks/useStore', () => ({
    useStore: () => ({
        run_panel: { is_running: false, has_open_contract: false },
        dbot: { is_bot_running: false },
    }),
}));

jest.mock('@/external/bot-skeleton/services/api/api-helpers', () => ({
    __esModule: true,
    default: { instance: { active_symbols: {} } },
}));

jest.mock('@/external/bot-skeleton/services/api/api-base', () => ({
    api_base: { is_running: false },
}));

jest.mock('../use-analysis-ticks', () => ({
    useAnalysisTicks: () => [],
}));

jest.mock('../sync-loaded-bot-market', () => ({
    syncLoadedBotMarket: jest.fn(() => ({ status: 'updated' })),
}));

const defaultProps = {
    syncLoadedBotMarketEnabled: false,
    onSyncLoadedBotMarketChange: jest.fn(),
    isPreviewMode: false,
};

describe('Analysis market sync toggle', () => {
    beforeEach(() => jest.clearAllMocks());

    it('does not synchronize market changes while OFF', () => {
        render(<Analysis {...defaultProps} />);

        fireEvent.change(screen.getByLabelText('Market'), { target: { value: 'R_10' } });

        expect(syncLoadedBotMarket).not.toHaveBeenCalled();
    });

    it('changes the parent-owned setting when the switch is toggled', () => {
        render(<Analysis {...defaultProps} />);

        fireEvent.click(screen.getByRole('switch', { name: /Sync Loaded Bot Market/ }));

        expect(defaultProps.onSyncLoadedBotMarketChange).toHaveBeenCalledWith(true);
    });

    it('requests synchronization for a market change while ON', () => {
        render(
            <Analysis
                {...defaultProps}
                syncLoadedBotMarketEnabled
            />
        );

        fireEvent.change(screen.getByLabelText('Market'), { target: { value: '1HZ50V' } });

        expect(syncLoadedBotMarket).toHaveBeenCalledWith(
            expect.objectContaining({
                instrument: '1HZ50V',
                isBotRunning: false,
                isPreview: false,
            })
        );
    });
});
