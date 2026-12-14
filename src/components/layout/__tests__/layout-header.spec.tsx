import { render, screen } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import Layout from '../index';

jest.mock('@/hooks/useStore', () => ({
    useStore: () => ({ quick_strategy: { is_open: false } }),
}));

jest.mock('@deriv-com/ui', () => ({
    useDevice: () => ({ isDesktop: true }),
}));

jest.mock('@/components/shared', () => ({
    crypto_currencies_display_order: [],
    fiat_currencies_display_order: [],
}));

jest.mock('@/external/bot-skeleton', () => ({ api_base: { api: null } }));

jest.mock('../header', () => ({
    __esModule: true,
    default: () => <header data-testid='app-header' />,
}));

jest.mock('../footer', () => ({
    __esModule: true,
    default: () => <footer />,
}));

jest.mock('../main-body', () => ({
    __esModule: true,
    default: ({ children }: { children: React.ReactNode }) => <main>{children}</main>,
}));

describe('Layout header visibility', () => {
    it('keeps the application header mounted during OAuth callback initialization', () => {
        window.history.replaceState({}, '', '/callback');

        render(
            <MemoryRouter initialEntries={['/callback']}>
                <Routes>
                    <Route element={<Layout />}>
                        <Route path='/callback' element={<div>Callback initialization</div>} />
                    </Route>
                </Routes>
            </MemoryRouter>
        );

        expect(screen.getByTestId('app-header')).toBeInTheDocument();
        expect(screen.getByText('Callback initialization')).toBeInTheDocument();
    });
});
