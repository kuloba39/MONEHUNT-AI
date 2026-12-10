import { UNDER7_SUPPORTED_MARKETS } from './under7-types';

/**
 * Offline import contract. Times are caller-supplied local monotonic
 * milliseconds; serverEpoch is retained only for sequence-quality checks.
 */
export type Under7FreshnessEvidenceRecord = {
    market?: unknown;
    event?: unknown;
    serverEpoch?: unknown;
    receivedMonotonicMs?: unknown;
    generationId?: unknown;
    captureId?: unknown;
    provenance?: unknown;
    evidenceKind?: unknown;
    [field: string]: unknown;
};

type IntervalStats = {
    count: number;
    minimumMs: number | null;
    medianMs: number | null;
    meanMs: number | null;
    p95Ms: number | null;
    p99Ms: number | null;
};

export type Under7MarketFreshnessAnalysis = {
    market: string;
    validTickCount: number;
    malformedRecordCount: number;
    duplicateTickCount: number;
    outOfOrderTickCount: number;
    interArrivalMs: IntervalStats;
    observedGapDurationsMs: number[];
    outageDurationsMs: number[];
    reconnectIntervalsMs: number[];
    generationChanges: Array<{ from: string | null; to: string | null; recordIndex: number }>;
    evidenceWindowBoundaries: Array<{ generationId: string | null; recordIndex: number }>;
    evidenceKinds: string[];
    captureIds: string[];
    warnings: string[];
};

export type Under7FreshnessAnalysis = {
    mode: 'OFFLINE_ONLY';
    timeoutCandidates: null;
    freshnessActivated: false;
    rawEvidence: readonly Under7FreshnessEvidenceRecord[];
    markets: Under7MarketFreshnessAnalysis[];
    unassignedMalformedRecordCount: number;
    warnings: string[];
};

const quantile = (values: number[], q: number): number | null => {
    if (values.length === 0) return null;
    const sorted = [...values].sort((a, b) => a - b);
    const position = (sorted.length - 1) * q;
    const lower = Math.floor(position);
    const fraction = position - lower;
    return sorted[lower] + (sorted[Math.ceil(position)] - sorted[lower]) * fraction;
};

const stats = (values: number[]): IntervalStats => ({
    count: values.length,
    minimumMs: values.length ? Math.min(...values) : null,
    medianMs: quantile(values, 0.5),
    meanMs: values.length
        ? values.reduce((sum, value) => sum + value, 0) / values.length
        : null,
    p95Ms: quantile(values, 0.95),
    p99Ms: quantile(values, 0.99),
});

const validTime = (value: unknown): value is number =>
    typeof value === 'number' && Number.isFinite(value) && value >= 0;

const isRecord = (value: unknown): value is Under7FreshnessEvidenceRecord =>
    value !== null && typeof value === 'object' && !Array.isArray(value);

/**
 * Summarizes imported evidence only. Input order and raw values are preserved;
 * no timeout is selected and no runtime freshness state is touched.
 */
export function analyzeUnder7FreshnessEvidence(
    input: readonly unknown[],
): Under7FreshnessAnalysis {
    const rawEvidence = input.map(value =>
        isRecord(value) ? value : ({ rawValue: value } as Under7FreshnessEvidenceRecord),
    );
    const rows = UNDER7_SUPPORTED_MARKETS.map(market => ({
        market,
        ticks: 0,
        malformed: 0,
        duplicates: 0,
        outOfOrder: 0,
        intervals: [] as number[],
        gaps: [] as number[],
        outages: [] as number[],
        reconnects: [] as number[],
        generations: [] as Under7MarketFreshnessAnalysis['generationChanges'],
        boundaries: [] as Under7MarketFreshnessAnalysis['evidenceWindowBoundaries'],
        kinds: new Set<string>(),
        captureIds: new Set<string>(),
        warnings: new Set<string>(),
        previousTick: null as { epoch: number; time: number; generation: string | null } | null,
        previousEpoch: null as number | null,
        generation: null as string | null,
        disconnectedAt: null as number | null,
        reconnectStartedAt: null as number | null,
        wasDisconnected: false,
    }));
    let unassignedMalformedRecordCount = 0;
    const knownEvents = new Set(['tick', 'connected', 'disconnected', 'reconnect', 'recovered']);

    rawEvidence.forEach((record, recordIndex) => {
        const row = rows.find(candidate => candidate.market === record.market);
        if (!row) {
            unassignedMalformedRecordCount += 1;
            return;
        }
        if (typeof record.evidenceKind === 'string') row.kinds.add(record.evidenceKind);
        if (typeof record.captureId === 'string') row.captureIds.add(record.captureId);
        const event = record.event;
        if (typeof event !== 'string' || !knownEvents.has(event)) {
            row.malformed += 1;
            row.warnings.add('Malformed or unsupported event record.');
            row.previousTick = null;
            return;
        }
        const time = record.receivedMonotonicMs;
        const hasTime = validTime(time);
        if (!hasTime) {
            row.malformed += 1;
            row.warnings.add('Missing or invalid local monotonic receive timestamp.');
            row.previousTick = null;
            if (event === 'tick') return;
        }
        const generation = typeof record.generationId === 'string'
            ? record.generationId
            : null;
        if (record.generationId !== undefined && generation === null) {
            row.malformed += 1;
            row.warnings.add('Malformed generation identifier.');
        }
        if (generation !== row.generation) {
            if (row.generation !== null || generation !== null) {
                row.generations.push({ from: row.generation, to: generation, recordIndex });
                row.boundaries.push({ generationId: generation, recordIndex });
                row.previousTick = null;
            }
            row.generation = generation;
        }
        if (event === 'tick') {
            if (!hasTime || !validTime(record.serverEpoch)) {
                if (hasTime) row.malformed += 1;
                row.warnings.add('Tick has a missing or malformed server epoch.');
                row.previousTick = null;
                return;
            }
            const epoch = record.serverEpoch;
            if (row.previousEpoch !== null) {
                if (epoch === row.previousEpoch) {
                    row.duplicates += 1;
                    row.warnings.add('Duplicate server tick epoch observed in input order.');
                } else if (epoch < row.previousEpoch) {
                    row.outOfOrder += 1;
                    row.warnings.add('Out-of-order server tick epoch observed; input was not reordered.');
                }
            }
            row.previousEpoch = epoch;
            if (row.previousTick?.generation === generation) {
                const delta = time - row.previousTick.time;
                if (delta > 0) {
                    row.intervals.push(delta);
                } else {
                    row.malformed += 1;
                    row.warnings.add('Non-increasing monotonic receive timestamp; interval omitted.');
                    row.previousTick = null;
                    return;
                }
            }
            row.previousTick = { epoch, time, generation };
            row.ticks += 1;
        } else if (event === 'disconnected' && hasTime) {
            row.disconnectedAt = time;
            row.wasDisconnected = true;
        } else if (event === 'reconnect' && hasTime) {
            if (row.wasDisconnected) row.reconnectStartedAt = time;
            else {
                row.disconnectedAt = time;
                row.wasDisconnected = true;
                row.warnings.add('Reconnect event has no preceding disconnect event.');
            }
        } else if ((event === 'connected' || event === 'recovered') && hasTime) {
            if (row.disconnectedAt !== null && time >= row.disconnectedAt) {
                row.outages.push(time - row.disconnectedAt);
            } else if (row.disconnectedAt !== null) {
                row.warnings.add('Connection event timestamp precedes disconnect timestamp.');
            }
            row.disconnectedAt = null;
            if (row.reconnectStartedAt !== null && time >= row.reconnectStartedAt) {
                row.reconnects.push(time - row.reconnectStartedAt);
            }
            row.wasDisconnected = false;
            row.reconnectStartedAt = null;
        }
    });
    const markets = rows.map(row => {
        if (row.intervals.length < 2) {
            row.warnings.add('Insufficient inter-arrival observations for a distribution summary.');
        }
        row.warnings.add(
            'No approved gap threshold or authoritative continuity semantics; intervals are not classified as missing ticks.',
        );
        if (row.kinds.size === 0 || [...row.kinds].some(kind => kind !== 'CAPTURED')) {
            row.warnings.add('Evidence includes non-captured or unclassified records; synthetic evidence is not market evidence.');
        }
        if (row.disconnectedAt !== null) row.warnings.add('Evidence ends during an outage; outage duration is right-censored.');
        return {
            market: row.market,
            validTickCount: row.ticks,
            malformedRecordCount: row.malformed,
            duplicateTickCount: row.duplicates,
            outOfOrderTickCount: row.outOfOrder,
            interArrivalMs: stats(row.intervals),
            observedGapDurationsMs: row.gaps,
            outageDurationsMs: row.outages,
            reconnectIntervalsMs: row.reconnects,
            generationChanges: row.generations,
            evidenceWindowBoundaries: row.boundaries,
            evidenceKinds: [...row.kinds],
            captureIds: [...row.captureIds],
            warnings: [...row.warnings],
        };
    });
    return {
        mode: 'OFFLINE_ONLY',
        timeoutCandidates: null,
        freshnessActivated: false,
        rawEvidence,
        markets,
        unassignedMalformedRecordCount,
        warnings: unassignedMalformedRecordCount
            ? ['Records with missing or unsupported market symbols were not assigned to a market.']
            : [],
    };
}
