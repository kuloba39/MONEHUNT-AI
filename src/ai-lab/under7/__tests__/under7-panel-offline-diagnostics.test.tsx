import { render, screen } from '@testing-library/react';
import { Under7Panel } from '../under7-panel';

describe('Under7 blocked-state diagnostics', () => {
    it('keeps unresolved owner decisions visible while the account guard blocks the feed', () => {
        render(
            <Under7Panel
                state={null}
                accountGuard={{
                    allowed: false,
                    reason: 'FRESH_DIRECT_DEMO_VERIFICATION_REQUIRED',
                }}
            />,
        );

        expect(
            screen.getByText(
                'Under7 blocked: FRESH_DIRECT_DEMO_VERIFICATION_REQUIRED',
            ),
        ).toBeInTheDocument();
        expect(screen.getByText(/W2 remains UNAVAILABLE/)).toBeInTheDocument();
        expect(screen.getByText(/W3 remains UNAVAILABLE/)).toBeInTheDocument();
        expect(screen.getByText(/no timeout is approved/)).toBeInTheDocument();
        expect(
            screen.getByText(/correction writing remains blocked/),
        ).toBeInTheDocument();
        expect(
            screen.getByText(/D8 tick continuity remains UNKNOWN/),
        ).toBeInTheDocument();
        expect(
            screen.getByText(/D10 clustering remains disabled/),
        ).toBeInTheDocument();
    });
});
