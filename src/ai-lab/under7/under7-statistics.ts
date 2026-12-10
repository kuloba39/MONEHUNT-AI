import { sha256Base64url } from '../../external/deriv-core/auth/crypto';

/*
 * D6 observation summaries. These functions describe evidence only. They do
 * not select a strategy, assign acceptance thresholds, or create an order.
 */

export type Under7EvaluationDataset =
    | 'HISTORICAL_DEVELOPMENT'
    | 'OUT_OF_SAMPLE'
    | 'FORWARD_OBSERVATION';

export type Under7ContinuityStatus =
    | 'VERIFIED'
    | 'UNVERIFIED'
    | 'INVALID';

export type Under7ContinuityAuthority =
    | 'D8_AUTHORITATIVE_SEQUENCE'
    | 'UNAVAILABLE'
    | 'NOT_APPLICABLE';

const VERIFIED_PROVENANCE_BRAND = Symbol(
    'under7.verified-data-provenance',
);

export interface Under7DataProvenance {
    dataset: Under7EvaluationDataset;
    datasetId: string;
    market: string;
    sourceId: string;
    sourceDigest: string;
    createdAt: string;
    observedAt: string;
    observedStartEpoch: number;
    observedEndEpoch: number;
    observationCount: number;
    extractionVersion: string;
    schemaVersion: string;
    sourceReferences: readonly string[];
    missingData: boolean;
    continuityStatus: Under7ContinuityStatus;
    continuityAuthority: Under7ContinuityAuthority;
    live: boolean;
}

export interface Under7VerifiedDataProvenance
    extends Under7DataProvenance {
    readonly [VERIFIED_PROVENANCE_BRAND]: true;
}

export interface Under7DataProvenanceInput extends Omit<
    Under7DataProvenance,
    'sourceDigest'
> {
    canonicalSourceData: string;
}

export interface Under7EvaluationThresholdPolicy {
    alpha: 'UNRESOLVED';
    power: 'UNRESOLVED';
    effectSize: 'UNRESOLVED';
    minimumSampleSize: 'UNRESOLVED';
    multipleComparison: 'UNRESOLVED';
}

export interface Under7EvaluationReadiness {
    ready: boolean;
    issues: string[];
    statisticalThresholds: Under7EvaluationThresholdPolicy;
}

export interface Under7ContractObservation {
    observationId: string;
    market: string;
    epoch: number;
    contractType: 'DIGITUNDER';
    barrier: number;
    outcome: 'WIN' | 'LOSS' | 'UNKNOWN';
    cost: number | null;
    payout: number | null;
    provenance: Under7DataProvenance;
}

export interface Under7TriggerPatternObservation {
    observationId: string;
    market: string;
    epoch: number;
    digit: 7 | 8 | 9;
    consecutiveRunLength: number;
    provenance: Under7DataProvenance;
}

export interface Under7ContractPerformanceSummary {
    observationCount: number;
    wins: number;
    losses: number;
    unknown: number;
    totalCost: number | null;
    totalPayout: number | null;
    byMarket: Record<string, {
        observations: number;
        wins: number;
        losses: number;
        unknown: number;
    }>;
    byDataset: Record<Under7EvaluationDataset, number>;
    evaluationReady: boolean;
    validationIssues: string[];
    methodologyVersion: string | null;
    statisticalThresholds: Under7EvaluationThresholdPolicy;
}

export interface Under7TriggerPatternSummary {
    observationCount: number;
    digitCounts: Record<'7' | '8' | '9', number>;
    consecutiveRuns: Record<string, number>;
    byMarket: Record<string, Record<'7' | '8' | '9', number>>;
    byDataset: Record<Under7EvaluationDataset, number>;
    evaluationReady: boolean;
    validationIssues: string[];
    methodologyVersion: string | null;
    statisticalThresholds: Under7EvaluationThresholdPolicy;
}

const STATISTICAL_THRESHOLDS: Under7EvaluationThresholdPolicy = Object.freeze({
    alpha: 'UNRESOLVED',
    power: 'UNRESOLVED',
    effectSize: 'UNRESOLVED',
    minimumSampleSize: 'UNRESOLVED',
    multipleComparison: 'UNRESOLVED',
});

const emptyDatasetCounts = (): Record<Under7EvaluationDataset, number> => ({
    HISTORICAL_DEVELOPMENT: 0,
    OUT_OF_SAMPLE: 0,
    FORWARD_OBSERVATION: 0,
});

const isFiniteAmount = (value: number | null): value is number =>
    typeof value === 'number' && Number.isFinite(value);

const isIsoTimestamp = (value: unknown): value is string =>
    typeof value === 'string' &&
    Number.isFinite(Date.parse(value));

const isSha256Base64url = (value: unknown): value is string =>
    typeof value === 'string' && /^[A-Za-z0-9_-]{43}$/.test(value);

const isDataset = (value: unknown): value is Under7EvaluationDataset =>
    value === 'HISTORICAL_DEVELOPMENT' ||
    value === 'OUT_OF_SAMPLE' ||
    value === 'FORWARD_OBSERVATION';

const sourceRangeOverlaps = (
    left: Under7DataProvenance,
    right: Under7DataProvenance,
): boolean =>
    left.observedStartEpoch <= right.observedEndEpoch &&
    right.observedStartEpoch <= left.observedEndEpoch;

export const createUnder7DataProvenance = async (
    input: Under7DataProvenanceInput,
): Promise<Under7VerifiedDataProvenance> => {
    if (
        typeof input.canonicalSourceData !== 'string' ||
        input.canonicalSourceData.length === 0
    ) {
        throw new Error(
            'Canonical source data is required to derive a dataset digest.',
        );
    }

    return {
        [VERIFIED_PROVENANCE_BRAND]: true,
        dataset: input.dataset,
        datasetId: input.datasetId,
        market: input.market,
        sourceId: input.sourceId,
        sourceDigest: await sha256Base64url(
            input.canonicalSourceData,
        ),
        createdAt: input.createdAt,
        observedAt: input.observedAt,
        observedStartEpoch: input.observedStartEpoch,
        observedEndEpoch: input.observedEndEpoch,
        observationCount: input.observationCount,
        extractionVersion: input.extractionVersion,
        schemaVersion: input.schemaVersion,
        sourceReferences: [...input.sourceReferences],
        missingData: input.missingData,
        continuityStatus: input.continuityStatus,
        continuityAuthority: input.continuityAuthority,
        live: input.live,
    };
};

const isVerifiedProvenance = (
    provenance: Under7DataProvenance,
): provenance is Under7VerifiedDataProvenance =>
    (provenance as Partial<Under7VerifiedDataProvenance>)[
        VERIFIED_PROVENANCE_BRAND
    ] === true;

export const verifyUnder7DataProvenanceDigest = async (
    provenance: Under7DataProvenance,
    canonicalSourceData: string,
): Promise<boolean> => {
    if (!isSha256Base64url(provenance.sourceDigest)) {
        return false;
    }

    return (
        await sha256Base64url(canonicalSourceData)
    ) === provenance.sourceDigest;
};

export const validateUnder7EvaluationProvenance = (
    provenance: Under7DataProvenance,
): string[] => {
    const issues: string[] = [];

    if (!isDataset(provenance.dataset)) {
        issues.push('DATASET_STAGE_INVALID');
    }
    if (!provenance.datasetId) {
        issues.push('DATASET_ID_REQUIRED');
    }
    if (!provenance.market) {
        issues.push('MARKET_REQUIRED');
    }
    if (!provenance.sourceId) {
        issues.push('SOURCE_ID_REQUIRED');
    }
    if (!isSha256Base64url(provenance.sourceDigest)) {
        issues.push('SOURCE_DIGEST_INVALID');
    }
    if (!isIsoTimestamp(provenance.createdAt) || !isIsoTimestamp(provenance.observedAt)) {
        issues.push('SOURCE_PROVENANCE_INCOMPLETE');
    }
    if (
        !Number.isSafeInteger(provenance.observedStartEpoch) ||
        !Number.isSafeInteger(provenance.observedEndEpoch) ||
        provenance.observedStartEpoch > provenance.observedEndEpoch
    ) {
        issues.push('OBSERVATION_BOUNDARIES_INVALID');
    }
    if (
        !Number.isSafeInteger(provenance.observationCount) ||
        provenance.observationCount < 1
    ) {
        issues.push('OBSERVATION_COUNT_INVALID');
    }
    if (!provenance.extractionVersion || !provenance.schemaVersion) {
        issues.push('TRANSFORMATION_SCHEMA_VERSION_REQUIRED');
    }
    if (
        !Array.isArray(provenance.sourceReferences) ||
        provenance.sourceReferences.length === 0
    ) {
        issues.push('SOURCE_REFERENCE_REQUIRED');
    }
    if (provenance.dataset === 'FORWARD_OBSERVATION' && !provenance.live) {
        issues.push('FORWARD_OBSERVATION_IS_NOT_LIVE');
    }
    if (
        provenance.continuityStatus === 'VERIFIED' &&
        provenance.continuityAuthority !== 'D8_AUTHORITATIVE_SEQUENCE'
    ) {
        issues.push('CONTINUITY_AUTHORITY_UNAVAILABLE');
    }
    if (provenance.continuityStatus === 'INVALID') {
        issues.push('CONTINUITY_INVALID');
    }

    return [...new Set(issues)];
};

export const validateUnder7EvaluationPartition = (
    observations: readonly {
        observationId: string;
        market?: string;
        epoch?: number;
        provenance: Under7DataProvenance;
    }[],
): string[] => {
    const issues: string[] = [];
    const observationIds = new Set<string>();
    const datasetIds = new Map<string, Under7DataProvenance>();

    for (const observation of observations) {
        if (observationIds.has(observation.observationId)) {
            issues.push('OBSERVATION_ID_REUSED_ACROSS_PARTITIONS');
        }
        observationIds.add(observation.observationId);
        issues.push(
            ...validateUnder7EvaluationProvenance(
                observation.provenance,
            ),
        );

        const existing = datasetIds.get(
            observation.provenance.datasetId,
        );
        if (existing) {
            if (existing.dataset !== observation.provenance.dataset) {
                issues.push('DATASET_ID_REUSED_ACROSS_STAGES');
            }
            if (existing.sourceDigest !== observation.provenance.sourceDigest) {
                issues.push('DATASET_ID_REUSED_WITH_DIFFERENT_DIGEST');
            }
        } else {
            datasetIds.set(
                observation.provenance.datasetId,
                observation.provenance,
            );
        }

        if (
            observation.epoch !== undefined &&
            (!Number.isSafeInteger(observation.epoch) ||
                !observation.market)
        ) {
            issues.push('OBSERVATION_IDENTITY_INVALID');
        }
    }

    const datasets = [...datasetIds.values()];
    for (const left of datasets) {
        for (const right of datasets) {
            if (left.datasetId >= right.datasetId) continue;
            if (
                left.dataset === 'HISTORICAL_DEVELOPMENT' &&
                right.dataset === 'OUT_OF_SAMPLE' &&
                (left.sourceId === right.sourceId ||
                    left.sourceDigest === right.sourceDigest ||
                    (left.market === right.market &&
                        sourceRangeOverlaps(left, right)))
            ) {
                issues.push('HISTORICAL_OUT_OF_SAMPLE_LEAKAGE');
            }
        }
    }

    return [...new Set(issues)];
};

export const validateUnder7EvaluationReadiness = (
    provenances: readonly Under7DataProvenance[],
): Under7EvaluationReadiness => {
    const issues = [
        ...provenances.flatMap(validateUnder7EvaluationProvenance),
    ];
    if (provenances.some(provenance => !isVerifiedProvenance(provenance))) {
        issues.push('SOURCE_DIGEST_NOT_VERIFIED_FROM_CANONICAL_DATA');
    }
    const stages = new Set(provenances.map(provenance => provenance.dataset));

    for (const stage of [
        'HISTORICAL_DEVELOPMENT',
        'OUT_OF_SAMPLE',
        'FORWARD_OBSERVATION',
    ] as const) {
        if (!stages.has(stage)) {
            issues.push(`EVALUATION_STAGE_UNAVAILABLE:${stage}`);
        }
    }

    issues.push(
        ...validateUnder7EvaluationPartition(
            provenances.map(provenance => ({
                observationId: provenance.datasetId,
                provenance,
            })),
        ),
    );

    return {
        ready: issues.length === 0,
        issues: [...new Set(issues)],
        statisticalThresholds: STATISTICAL_THRESHOLDS,
    };
};

const summaryValidation = (
    provenances: readonly Under7DataProvenance[],
    methodologyVersion: string | undefined,
): { evaluationReady: boolean; validationIssues: string[] } => {
    const readiness = validateUnder7EvaluationReadiness(provenances);
    const validationIssues = [...readiness.issues];

    if (!methodologyVersion) {
        validationIssues.push('METHODOLOGY_VERSION_REQUIRED');
    }

    return {
        evaluationReady: validationIssues.length === 0,
        validationIssues: [...new Set(validationIssues)],
    };
};

export const summarizeUnder7ContractPerformance = (
    observations: readonly Under7ContractObservation[],
    methodologyVersion?: string,
): Under7ContractPerformanceSummary => {
    const summary: Under7ContractPerformanceSummary = {
        observationCount: observations.length,
        wins: 0,
        losses: 0,
        unknown: 0,
        totalCost: 0,
        totalPayout: 0,
        byMarket: {},
        byDataset: emptyDatasetCounts(),
        evaluationReady: false,
        validationIssues: [],
        methodologyVersion: methodologyVersion ?? null,
        statisticalThresholds: STATISTICAL_THRESHOLDS,
    };

    for (const observation of observations) {
        const market = summary.byMarket[observation.market] ??= {
            observations: 0,
            wins: 0,
            losses: 0,
            unknown: 0,
        };
        market.observations += 1;
        summary.byDataset[observation.provenance.dataset] += 1;

        if (observation.outcome === 'WIN') {
            summary.wins += 1;
            market.wins += 1;
        } else if (observation.outcome === 'LOSS') {
            summary.losses += 1;
            market.losses += 1;
        } else {
            summary.unknown += 1;
            market.unknown += 1;
        }

        if (summary.totalCost !== null) {
            if (isFiniteAmount(observation.cost)) {
                summary.totalCost += observation.cost;
            } else {
                summary.totalCost = null;
            }
        }
        if (summary.totalPayout !== null) {
            if (isFiniteAmount(observation.payout)) {
                summary.totalPayout += observation.payout;
            } else {
                summary.totalPayout = null;
            }
        }
    }

    const validation = summaryValidation(
        observations.map(observation => observation.provenance),
        methodologyVersion,
    );
    if (
        observations.some(
            observation =>
                observation.contractType !== 'DIGITUNDER' ||
                observation.barrier !== 7 ||
                observation.market !== observation.provenance.market,
        )
    ) {
        validation.validationIssues.push(
            'CONTRACT_DEFINITION_OR_MARKET_INVALID',
        );
        validation.evaluationReady = false;
    }
    summary.evaluationReady = validation.evaluationReady;
    summary.validationIssues = validation.validationIssues;

    return summary;
};

export const summarizeUnder7TriggerPatterns = (
    observations: readonly Under7TriggerPatternObservation[],
    methodologyVersion?: string,
): Under7TriggerPatternSummary => {
    const summary: Under7TriggerPatternSummary = {
        observationCount: observations.length,
        digitCounts: { '7': 0, '8': 0, '9': 0 },
        consecutiveRuns: {},
        byMarket: {},
        byDataset: emptyDatasetCounts(),
        evaluationReady: false,
        validationIssues: [],
        methodologyVersion: methodologyVersion ?? null,
        statisticalThresholds: STATISTICAL_THRESHOLDS,
    };

    for (const observation of observations) {
        const digit = String(observation.digit) as '7' | '8' | '9';
        const market = summary.byMarket[observation.market] ??= {
            '7': 0,
            '8': 0,
            '9': 0,
        };
        summary.digitCounts[digit] += 1;
        market[digit] += 1;
        summary.byDataset[observation.provenance.dataset] += 1;
        const run = String(observation.consecutiveRunLength);
        summary.consecutiveRuns[run] =
            (summary.consecutiveRuns[run] ?? 0) + 1;
    }

    const validation = summaryValidation(
        observations.map(observation => observation.provenance),
        methodologyVersion,
    );
    if (
        observations.some(
            observation =>
                observation.market !== observation.provenance.market,
        )
    ) {
        validation.validationIssues.push(
            'TRIGGER_PATTERN_MARKET_INVALID',
        );
        validation.evaluationReady = false;
    }
    summary.evaluationReady = validation.evaluationReady;
    summary.validationIssues = validation.validationIssues;

    return summary;
};
