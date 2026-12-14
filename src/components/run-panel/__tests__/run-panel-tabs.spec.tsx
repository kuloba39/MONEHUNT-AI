import { fireEvent, render, screen } from '@testing-library/react';
import { makeAutoObservable } from 'mobx';
import RunPanel from '../run-panel';

const mockClearStatClick = jest.fn();

let mockRunPanel: any;

mockRunPanel = makeAutoObservable({
    active_index: 0,
    is_drawer_open: true,
    is_running: false,
    is_statistics_info_modal_open: false,
    is_clear_stat_disabled: false,
    onClearStatClick() {
        mockClearStatClick();
    },
    onMount: jest.fn(),
    onUnmount: jest.fn(),
    onRunButtonClick: jest.fn(),
    setActiveTabIndex: (index: number) => {
        mockRunPanel.active_index = index;
    },
    toggleDrawer: (isOpen: boolean) => {
        mockRunPanel.is_drawer_open = isOpen;
    },
    toggleStatisticsInfoModal: jest.fn(),
});

let mockIsDesktop = true;

jest.mock('@/hooks/useStore', () => ({
    useStore: () => ({
        client: { currency: 'USD' },
        dashboard: { active_tab: 1, active_tour: false },
        run_panel: mockRunPanel,
        transactions: {
            statistics: {
                total_payout: 0,
                total_profit: 0,
                total_stake: 0,
                won_contracts: 0,
                lost_contracts: 0,
                number_of_runs: 0,
            },
            transactions: [],
        },
    }),
}));

jest.mock('@deriv-com/ui', () => ({
    useDevice: () => ({ isDesktop: mockIsDesktop }),
}));

jest.mock('@/components/summary', () => ({
    __esModule: true,
    default: () => <div data-testid='summary-content'>Summary records</div>,
}));

jest.mock('@/components/transactions', () => ({
    __esModule: true,
    default: () => <div data-testid='transactions-content'>Transaction records</div>,
}));

jest.mock('@/components/journal', () => ({
    __esModule: true,
    default: () => <div data-testid='journal-content'>Journal history</div>,
}));

jest.mock('@/components/trade-animation', () => ({
    __esModule: true,
    default: () => <div data-testid='trade-controls' />,
}));

jest.mock('@/components/shared_ui/modal', () => {
    const Modal = () => null;
    Modal.Body = () => null;
    return { __esModule: true, default: Modal };
});

jest.mock('@/components/shared_ui/money', () => ({
    __esModule: true,
    default: () => null,
}));

jest.mock('@deriv-com/translations', () => ({
    Localize: ({ i18n_default_text, children }: { i18n_default_text?: string; children?: React.ReactNode }) => (
        <span>{children ?? i18n_default_text}</span>
    ),
    localize: (text: string) => text,
}));

describe('RunPanel tab navigation', () => {
    beforeEach(() => {
        mockRunPanel.active_index = 0;
        mockRunPanel.is_drawer_open = true;
        mockRunPanel.is_clear_stat_disabled = false;
        mockClearStatClick.mockClear();
        mockIsDesktop = true;
    });

    it.each([false, true])('keeps all sections navigable when the bot running state is %s', isRunning => {
        mockRunPanel.is_running = isRunning;
        render(<RunPanel />);

        expect(screen.getByTestId('summary-content')).toBeInTheDocument();

        fireEvent.click(screen.getByText('Transactions'));
        expect(screen.getByTestId('transactions-content')).toBeInTheDocument();

        fireEvent.click(screen.getByText('Journal'));
        expect(screen.getByTestId('journal-content')).toBeInTheDocument();

        fireEvent.click(screen.getByText('Summary'));
        expect(screen.getByTestId('summary-content')).toBeInTheDocument();

        expect(screen.getByText('Summary')).toBeInTheDocument();
    });

    it('renders the three tabs on mobile while preserving the Reset action', () => {
        mockIsDesktop = false;
        render(<RunPanel />);

        expect(screen.getByText('Summary')).toBeInTheDocument();
        expect(screen.getByText('Transactions')).toBeInTheDocument();
        expect(screen.getByText('Journal')).toBeInTheDocument();

        fireEvent.click(document.querySelector('.dc-drawer__toggle')!);
        fireEvent.click(screen.getByRole('button', { name: 'Reset' }));
        expect(mockClearStatClick).toHaveBeenCalledTimes(1);
    });

    it('preserves the desktop Reset action', () => {
        render(<RunPanel />);

        fireEvent.click(screen.getByRole('button', { name: 'Reset' }));
        expect(mockClearStatClick).toHaveBeenCalledTimes(1);
    });
});
