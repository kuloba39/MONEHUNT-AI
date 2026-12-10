import { ChangeEvent, useState } from 'react';
import {
    analyzeUnder7FreshnessEvidence,
    Under7FreshnessAnalysis,
} from './under7-freshness-analysis';

const MAX_IMPORT_BYTES = 5 * 1024 * 1024;

export const Under7FreshnessEvidenceImport = () => {
    const [analysis, setAnalysis] = useState<Under7FreshnessAnalysis | null>(null);
    const [error, setError] = useState<string | null>(null);

    const importFile = async (event: ChangeEvent<HTMLInputElement>) => {
        const file = event.currentTarget.files?.[0];
        setAnalysis(null);
        setError(null);
        if (!file) return;
        if (file.size > MAX_IMPORT_BYTES) {
            setError('Evidence file exceeds the 5 MiB offline import limit.');
            return;
        }
        try {
            const parsed: unknown = JSON.parse(await file.text());
            if (!Array.isArray(parsed)) {
                throw new Error('Expected a JSON array of evidence records.');
            }
            setAnalysis(analyzeUnder7FreshnessEvidence(parsed));
        } catch (cause) {
            setError(
                cause instanceof Error
                    ? cause.message
                    : 'Could not read the evidence file.',
            );
        }
    };

    return (
        <section className='under7-panel__section' aria-labelledby='under7-freshness-import-title'>
            <h3 id='under7-freshness-import-title'>Offline W4 freshness evidence</h3>
            <p>
                Analyze an existing JSON evidence file locally. This does not
                collect feed data, mark markets fresh, or select timeouts.
            </p>
            <label>
                Import evidence JSON
                <input
                    type='file'
                    accept='application/json,.json'
                    onChange={importFile}
                />
            </label>
            {error && <p role='alert'>{error}</p>}
            {analysis && (
                <div aria-live='polite'>
                    <p>
                        Offline summary only; timeout candidates: none;
                        freshness activation: no.
                    </p>
                    {analysis.unassignedMalformedRecordCount > 0 && (
                        <p>
                            Unassigned malformed records:{' '}
                            {analysis.unassignedMalformedRecordCount}
                        </p>
                    )}
                    <table>
                        <thead>
                            <tr>
                                <th scope='col'>Market</th>
                                <th scope='col'>Valid ticks</th>
                                <th scope='col'>Malformed</th>
                                <th scope='col'>Duplicate / out of order</th>
                                <th scope='col'>Mean inter-arrival (ms)</th>
                                <th scope='col'>P95 (ms)</th>
                                <th scope='col'>Evidence kind</th>
                            </tr>
                        </thead>
                        <tbody>
                            {analysis.markets.map(market => (
                                <tr key={market.market}>
                                    <th scope='row'>{market.market}</th>
                                    <td>{market.validTickCount}</td>
                                    <td>{market.malformedRecordCount}</td>
                                    <td>
                                        {market.duplicateTickCount} /{' '}
                                        {market.outOfOrderTickCount}
                                    </td>
                                    <td>{market.interArrivalMs.meanMs ?? 'insufficient'}</td>
                                    <td>{market.interArrivalMs.p95Ms ?? 'insufficient'}</td>
                                    <td>
                                        {market.evidenceKinds.length
                                            ? market.evidenceKinds.join(', ')
                                            : 'unclassified'}
                                    </td>
                                </tr>
                            ))}
                        </tbody>
                    </table>
                    <p>
                        Warnings: {analysis.markets.reduce(
                            (count, market) => count + market.warnings.length,
                            analysis.warnings.length,
                        )}
                    </p>
                </div>
            )}
        </section>
    );
};
