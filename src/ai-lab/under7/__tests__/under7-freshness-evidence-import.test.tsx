import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { Under7FreshnessEvidenceImport } from '../under7-freshness-evidence-import';

describe('Under7 offline W4 evidence import', () => {
    it('summarizes imported evidence without freshness activation or timeout selection', async () => {
        render(<Under7FreshnessEvidenceImport />);
        const file = new File(
            [
                JSON.stringify([
                    {
                        market: '1HZ10V',
                        event: 'tick',
                        serverEpoch: 10,
                        receivedMonotonicMs: 20,
                        generationId: 'fixture',
                        evidenceKind: 'SYNTHETIC',
                    },
                ]),
            ],
            'fixture.json',
            { type: 'application/json' },
        );
        Object.defineProperty(file, 'text', {
            value: async () => file.name && JSON.stringify([
                {
                    market: '1HZ10V',
                    event: 'tick',
                    serverEpoch: 10,
                    receivedMonotonicMs: 20,
                    generationId: 'fixture',
                    evidenceKind: 'SYNTHETIC',
                },
            ]),
        });
        fireEvent.change(screen.getByLabelText('Import evidence JSON'), {
            target: { files: [file] },
        });

        await waitFor(() =>
            expect(screen.getByText(/timeout candidates: none/i)).toBeInTheDocument(),
        );
        expect(screen.getByText('SYNTHETIC')).toBeInTheDocument();
        expect(screen.getByText('1HZ10V')).toBeInTheDocument();
        expect(screen.getByText(/freshness activation: no/i)).toBeInTheDocument();
    });

    it('rejects non-array JSON and oversized files', async () => {
        render(<Under7FreshnessEvidenceImport />);
        const file = new File(['{}'], 'bad.json', { type: 'application/json' });
        Object.defineProperty(file, 'text', { value: async () => '{}' });
        fireEvent.change(screen.getByLabelText('Import evidence JSON'), {
            target: { files: [file] },
        });
        expect(await screen.findByRole('alert')).toHaveTextContent(
            'Expected a JSON array of evidence records.',
        );

        const oversized = new File([''], 'large.json', { type: 'application/json' });
        Object.defineProperty(oversized, 'size', { value: 5 * 1024 * 1024 + 1 });
        fireEvent.change(screen.getByLabelText('Import evidence JSON'), {
            target: { files: [oversized] },
        });
        expect(await screen.findByRole('alert')).toHaveTextContent(
            'Evidence file exceeds the 5 MiB offline import limit.',
        );
    });
});
