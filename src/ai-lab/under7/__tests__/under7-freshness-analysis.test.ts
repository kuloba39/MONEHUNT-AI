import { analyzeUnder7FreshnessEvidence } from '../under7-freshness-analysis';
import { UNDER7_SUPPORTED_MARKETS } from '../under7-types';

const tick = (
    market: string,
    epoch: number,
    time: number,
    extra: Record<string, unknown> = {},
) => ({
    market,
    event: 'tick',
    serverEpoch: epoch,
    receivedMonotonicMs: time,
    generationId: 'g1',
    captureId: 'capture-1',
    evidenceKind: 'CAPTURED',
    provenance: 'imported fixture',
    ...extra,
});

describe('offline Under7 freshness evidence analyzer', () => {
    it('returns independent results for all 13 markets without selecting freshness', () => {
        const result = analyzeUnder7FreshnessEvidence(
            UNDER7_SUPPORTED_MARKETS.flatMap((market, index) => [
                tick(market, index + 100, 10),
                tick(market, index + 101, 20),
                tick(market, index + 102, 40),
            ]),
        );
        expect(result.markets.map(item => item.market)).toEqual(UNDER7_SUPPORTED_MARKETS);
        expect(result.markets.every(item => item.validTickCount === 3)).toBe(true);
        expect(result.markets.every(item => item.interArrivalMs.meanMs === 15)).toBe(true);
        expect(result.timeoutCandidates).toBeNull();
        expect(result.freshnessActivated).toBe(false);
        expect(result.mode).toBe('OFFLINE_ONLY');
    });

    it('uses local monotonic deltas, not server epoch deltas, for inter-arrival measurements', () => {
        const result = analyzeUnder7FreshnessEvidence([
            tick('1HZ10V', 100, 5),
            tick('1HZ10V', 900000, 17),
            tick('1HZ10V', 900001, 40),
        ]).markets[0];
        expect(result.interArrivalMs).toEqual({
            count: 2,
            minimumMs: 12,
            medianMs: 17.5,
            meanMs: 17.5,
            p95Ms: 22.45,
            p99Ms: 22.89,
        });
        expect(result.observedGapDurationsMs).toEqual([]);
        expect(result.warnings).toContain(
            'No approved gap threshold or authoritative continuity semantics; intervals are not classified as missing ticks.',
        );
    });

    it('reports duplicate and out-of-order epochs without sorting, and isolates malformed rows', () => {
        const bad = tick('1HZ15V', 10, 5);
        const records = [
            tick('1HZ15V', 10, 10),
            tick('1HZ15V', 10, 20),
            tick('1HZ15V', 9, 30),
            { ...bad, receivedMonotonicMs: -1 },
            tick('1HZ15V', 11, 40),
        ];
        const result = analyzeUnder7FreshnessEvidence(records).markets[1];
        expect(result.duplicateTickCount).toBe(1);
        expect(result.outOfOrderTickCount).toBe(1);
        expect(result.malformedRecordCount).toBe(1);
        expect(result.validTickCount).toBe(4);
        expect(result.interArrivalMs.count).toBe(2);
        expect(result.warnings).toContain('Out-of-order server tick epoch observed; input was not reordered.');
    });

    it('omits intervals across non-increasing local monotonic timestamps', () => {
        const result = analyzeUnder7FreshnessEvidence([
            tick('1HZ25V', 1, 10),
            tick('1HZ25V', 2, 20),
            tick('1HZ25V', 3, 15),
            tick('1HZ25V', 4, 25),
        ]).markets[2];
        expect(result.malformedRecordCount).toBe(1);
        expect(result.interArrivalMs.count).toBe(1);
        expect(result.interArrivalMs.meanMs).toBe(10);
        expect(result.warnings).toContain(
            'Non-increasing monotonic receive timestamp; interval omitted.',
        );
    });

    it('records connection outages, reconnect intervals and generation boundaries', () => {
        const event = (name: string, time: number, generationId: string) => ({
            market: 'R_10', event: name, receivedMonotonicMs: time, generationId,
            evidenceKind: 'CAPTURED', captureId: 's1',
        });
        const result = analyzeUnder7FreshnessEvidence([
            tick('R_10', 1, 10, { generationId: 'g1' }),
            event('disconnected', 20, 'g1'),
            event('reconnect', 30, 'g2'),
            event('recovered', 45, 'g2'),
            tick('R_10', 2, 50, { generationId: 'g2' }),
        ]).markets[8];
        expect(result.outageDurationsMs).toEqual([25]);
        expect(result.reconnectIntervalsMs).toEqual([15]);
        expect(result.generationChanges).toEqual([
            { from: null, to: 'g1', recordIndex: 0 },
            { from: 'g1', to: 'g2', recordIndex: 2 },
        ]);
        expect(result.evidenceWindowBoundaries).toEqual([
            { generationId: 'g1', recordIndex: 0 },
            { generationId: 'g2', recordIndex: 2 },
        ]);
    });

    it('preserves original input records, identifies synthetic evidence and flags empty or insufficient data', () => {
        const synthetic = tick('R_25', 1, 1, { evidenceKind: 'SYNTHETIC' });
        const result = analyzeUnder7FreshnessEvidence([synthetic]);
        expect(result.rawEvidence[0]).toBe(synthetic);
        expect(result.markets[9].evidenceKinds).toEqual(['SYNTHETIC']);
        expect(result.markets[9].warnings).toContain(
            'Evidence includes non-captured or unclassified records; synthetic evidence is not market evidence.',
        );
        expect(result.markets[9].interArrivalMs.minimumMs).toBeNull();
        expect(result.markets[9].warnings).toContain(
            'Insufficient inter-arrival observations for a distribution summary.',
        );
        const empty = analyzeUnder7FreshnessEvidence([]);
        expect(empty.markets).toHaveLength(13);
        expect(empty.markets.every(item => item.validTickCount === 0)).toBe(true);
    });

    it('reports unassigned records and a right-censored outage without inventing a duration', () => {
        const result = analyzeUnder7FreshnessEvidence([
            { market: 'not-a-market', event: 'tick' },
            { market: 'R_50', event: 'disconnected', receivedMonotonicMs: 4 },
        ]);
        expect(result.unassignedMalformedRecordCount).toBe(1);
        expect(result.markets[10].outageDurationsMs).toEqual([]);
        expect(result.markets[10].warnings).toContain(
            'Evidence ends during an outage; outage duration is right-censored.',
        );
    });
});
