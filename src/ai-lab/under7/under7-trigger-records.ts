import {
    isUnder7MarketEligible,
} from './under7-market';
import {
    Under7ContinuityEvidence,
    Under7MarketMetadata,
    Under7Trigger,
    Under7TriggerAppendOutcome,
    Under7TriggerAppendResult,
    Under7TriggerRecord,
    Under7TriggerRecordPersistence,
    Under7TriggerRecordStatus,
    Under7TriggerRecordSummary,
} from './under7-types';

/*
 * Durable trigger records.
 *
 * Records are append-only. A trigger candidate is written with the
 * eligibility, continuity and evidence state that existed when it was
 * observed. Records are never upgraded to CURRENT after the fact; status is
 * derived from the frozen snapshot. Re-observing the same canonical window
 * either duplicates it (identical frozen evidence) or records a conflict
 * (changed frozen evidence). Ordinary observation never creates a revision;
 * only the separately authorized correction workflow may do so. No record is
 * ever deleted because storage is full or unavailable.
 */

export interface Under7RecordStorage {
    getItem(key: string): string | null;
    setItem(key: string, value: string): void;
}

export interface Under7TriggerRecordStoreLike {
    append(
        trigger: Under7Trigger,
        metadata: Under7MarketMetadata,
        detectedAt?: string,
    ): Under7TriggerAppendResult;
    appendWithPersistence?(
        trigger: Under7Trigger,
        metadata: Under7MarketMetadata,
        detectedAt?: string,
    ): {
        result: Under7TriggerAppendResult;
        persisted: Promise<{
            persisted: boolean;
            error: string | null;
        }>;
    };
    getRecords(): readonly Under7TriggerRecord[];
    getCanonicalRecords(): readonly Under7TriggerRecord[];
    getSummary(): Under7TriggerRecordSummary;
}

export const UNDER7_TRIGGER_RECORD_STORAGE_KEY =
    'under7.trigger-records.v1';

const resolveDefaultStorage = ():
    | Under7RecordStorage
    | null => {
    try {
        if (
            typeof window !== 'undefined' &&
            window.localStorage
        ) {
            return window.localStorage;
        }
    } catch {
        return null;
    }

    return null;
};

const isQuotaError = (error: unknown): boolean => {
    if (error === null || typeof error !== 'object') {
        return false;
    }

    const candidate = error as {
        name?: unknown;
        code?: unknown;
        message?: unknown;
    };

    return (
        candidate.name === 'QuotaExceededError' ||
        candidate.name ===
            'NS_ERROR_DOM_QUOTA_REACHED' ||
        candidate.code === 22 ||
        candidate.code === 1014 ||
        (typeof candidate.message === 'string' &&
            /quota/i.test(candidate.message))
    );
};

const deriveStatus = (
    trigger: Under7Trigger,
): Under7TriggerRecordStatus => {
    if (trigger.evidenceContinuity === 'UNKNOWN') {
        return 'UNKNOWN';
    }

    if (
        trigger.evidenceContinuity ===
            'VERIFIED_DISCONTINUOUS' ||
        !trigger.eligibilityVerified ||
        !trigger.evidenceValid
    ) {
        return 'STALE';
    }

    return 'CURRENT';
};

const describeUnknowns = (
    trigger: Under7Trigger,
    metadata: Under7MarketMetadata,
): string[] => {
    const unknowns: string[] = [
        'Observation-only: no order is prepared or executed.',
    ];

    if (!isUnder7MarketEligible(metadata)) {
        unknowns.push(
            'Market eligibility was not verified for the observed evidence.',
        );
    }

    if (!trigger.eligibilityVerified) {
        unknowns.push(
            'Trigger eligibility was not verified for every retained tick.',
        );
    }

    if (trigger.evidenceContinuity === 'UNKNOWN') {
        unknowns.push(
            'Authoritative sequence evidence for continuity is unavailable.',
        );
    } else if (
        trigger.evidenceContinuity ===
        'VERIFIED_DISCONTINUOUS'
    ) {
        unknowns.push(
            'Authoritative sequence evidence proves a continuity gap.',
        );
    }

    if (
        trigger.continuityHeuristic === 'DISCONTINUOUS'
    ) {
        unknowns.push(
            'Epoch-spacing heuristic detected a continuity gap.',
        );
    }

    if (!trigger.evidenceValid) {
        unknowns.push(
            'Trigger evidence failed the validity gate.',
        );
    }

    return unknowns;
};

const recordSignature = (
    record: Under7TriggerRecord,
): string =>
    JSON.stringify({
        market: record.market,
        digits: record.digits,
        epochs: record.epochs,
        detectedAtEpoch: record.detectedAtEpoch,
        runLength: record.runLength,
        occurredDuringCooldown:
            record.occurredDuringCooldown,
        qualificationComplete:
            record.qualificationComplete,
        evidenceIntegrity: record.evidenceIntegrity,
        continuityEvidence: record.continuityEvidence,
        continuityHeuristic:
            record.continuityHeuristic,
        eligibility: record.eligibility,
        evidenceValid: record.evidenceValid,
        status: record.status,
        identityStatus: record.identityStatus,
        overlapPolicy: record.overlapPolicy,
        unknowns: record.unknowns,
    });

export function createUnder7TriggerRecord(
    trigger: Under7Trigger,
    metadata: Under7MarketMetadata,
    detectedAt = new Date().toISOString(),
): Under7TriggerRecord {
    const status = deriveStatus(trigger);

    return {
        id: `${trigger.id}#${1}`,
        schemaVersion: 1,
        triggerId: trigger.id,
        market: trigger.market,
        digits: trigger.digits,
        epochs: trigger.epochs,
        detectedAtEpoch: trigger.detectedAtEpoch,
        detectedAt,
        runLength: trigger.runLength,
        occurredDuringCooldown:
            trigger.occurredDuringCooldown,
        qualificationComplete:
            trigger.qualificationComplete,
        evidenceIntegrity: trigger.evidenceIntegrity,
        continuityEvidence: trigger.evidenceContinuity,
        continuityHeuristic:
            trigger.continuityHeuristic,
        eligibility: {
            status: isUnder7MarketEligible(metadata)
                ? 'ELIGIBLE'
                : 'INELIGIBLE',
            exchangeOpen: metadata.exchangeOpen,
            tradingSuspended:
                metadata.tradingSuspended,
            contractSupported:
                metadata.contractSupported,
        },
        evidenceValid: trigger.evidenceValid,
        status,
        identityStatus: trigger.identityStatus,
        overlapPolicy: trigger.overlapPolicy,
        revision: 1,
        previousStatus: null,
        persistence: 'MEMORY_ONLY',
        storeError: null,
        unknowns: describeUnknowns(trigger, metadata),
    };
}

export const under7TriggerFromRecord = (
    record: Under7TriggerRecord,
): Under7Trigger => ({
    id: record.triggerId,
    market: record.market,
    digits: record.digits,
    epochs: record.epochs,
    detectedAtEpoch: record.detectedAtEpoch,
    qualificationDigits: null,
    qualificationComplete: record.qualificationComplete,
    runLength: record.runLength,
    occurredDuringCooldown: record.occurredDuringCooldown,
    evidenceIntegrity: record.evidenceIntegrity,
    evidenceContinuity: record.continuityEvidence,
    continuityHeuristic: record.continuityHeuristic,
    eligibilityVerified: record.eligibility.status === 'ELIGIBLE',
    evidenceValid: record.evidenceValid,
    overlapPolicy: record.overlapPolicy,
    identityStatus: record.identityStatus,
});

const emptySummary = (
    storageKey: string,
): Under7TriggerRecordSummary => ({
    count: 0,
    current: 0,
    stale: 0,
    unknown: 0,
    duplicates: 0,
    conflicts: 0,
    revisions: 0,
    storageExhausted: 0,
    lastPersistence: 'UNAVAILABLE',
    lastPersistenceError: null,
    storageKey,
});

export class Under7TriggerRecordStore
    implements Under7TriggerRecordStoreLike
{
    private readonly storage: Under7RecordStorage | null;

    private readonly storageKey: string;

    private records: Under7TriggerRecord[] = [];

    private duplicates = 0;

    private conflicts = 0;

    private revisions = 0;

    private storageExhausted = 0;

    private lastPersistence: Under7TriggerRecordPersistence =
        'UNAVAILABLE';

    private lastPersistenceError: string | null = null;

    constructor(
        storage: Under7RecordStorage | null =
            resolveDefaultStorage(),
        storageKey: string =
            UNDER7_TRIGGER_RECORD_STORAGE_KEY,
    ) {
        this.storage = storage;
        this.storageKey = storageKey;
        this.load();
    }

    append(
        trigger: Under7Trigger,
        metadata: Under7MarketMetadata,
        detectedAt = new Date().toISOString(),
    ): Under7TriggerAppendResult {
        const created = createUnder7TriggerRecord(
            trigger,
            metadata,
            detectedAt,
        );
        const index = this.records.findIndex(
            item => item.triggerId === created.triggerId,
        );

        if (index >= 0) {
            const existing = this.records[index];

            if (
                recordSignature(existing) ===
                recordSignature(created)
            ) {
                this.duplicates += 1;

                return {
                    outcome: 'DUPLICATE',
                    record: existing,
                    persisted:
                        existing.persistence ===
                        'PERSISTED',
                    error: existing.storeError,
                };
            }

            this.conflicts += 1;

            return {
                outcome: 'CONFLICT',
                record: existing,
                persisted:
                    existing.persistence ===
                    'PERSISTED',
                error: existing.storeError,
            };
        }

        this.records.push(created);

        return this.persistAndReport('APPENDED', created);
    }

    getRecords(): readonly Under7TriggerRecord[] {
        return this.records;
    }

    getCanonicalRecords(): readonly Under7TriggerRecord[] {
        return this.records;
    }

    getSummary(): Under7TriggerRecordSummary {
        const summary = emptySummary(
            this.storageKey,
        );

        summary.count = this.records.length;
        summary.duplicates = this.duplicates;
        summary.conflicts = this.conflicts;
        summary.revisions = this.revisions;
        summary.storageExhausted =
            this.storageExhausted;

        for (const record of this.records) {
            if (record.status === 'CURRENT') {
                summary.current += 1;
            } else if (record.status === 'STALE') {
                summary.stale += 1;
            } else {
                summary.unknown += 1;
            }
        }

        summary.lastPersistence =
            this.lastPersistence;
        summary.lastPersistenceError =
            this.lastPersistenceError;

        return summary;
    }

    private persistAndReport(
        outcome: Under7TriggerAppendOutcome,
        record: Under7TriggerRecord,
    ): Under7TriggerAppendResult {
        this.persist(record);

        return {
            outcome:
                record.persistence === 'PERSISTED'
                    ? outcome
                    : record.persistence ===
                        'STORAGE_EXHAUSTED'
                        ? 'STORAGE_EXHAUSTED'
                        : 'STORAGE_UNAVAILABLE',
            record,
            persisted:
                record.persistence === 'PERSISTED',
            error: record.storeError,
        };
    }

    private load(): void {
        if (!this.storage) {
            this.lastPersistence = 'UNAVAILABLE';
            return;
        }

        try {
            const raw = this.storage.getItem(
                this.storageKey,
            );

            if (!raw) {
                this.lastPersistence = 'MEMORY_ONLY';
                return;
            }

            const parsed = JSON.parse(raw);

            if (!Array.isArray(parsed)) {
                throw new Error(
                    'Stored trigger records are not an array.',
                );
            }

            this.records = parsed
                .map(item => this.migrate(item))
                .filter(
                    (
                        item,
                    ): item is Under7TriggerRecord =>
                        item !== null,
                );

            this.lastPersistence = 'PERSISTED';
        } catch (error) {
            this.records = [];
            this.lastPersistence = 'UNAVAILABLE';
            this.lastPersistenceError = String(error);
        }
    }

    private migrate(
        value: unknown,
    ): Under7TriggerRecord | null {
        if (
            value === null ||
            typeof value !== 'object'
        ) {
            return null;
        }

        const item = value as Record<string, unknown>;

        if (
            typeof item.id !== 'string' ||
            typeof item.market !== 'string' ||
            typeof item.triggerId !== 'string' ||
            !Array.isArray(item.digits) ||
            item.digits.length !== 3 ||
            !Array.isArray(item.epochs) ||
            item.epochs.length !== 3
        ) {
            return null;
        }

        const continuityEvidence =
            item.continuityEvidence;
        const continuityHeuristic =
            item.continuityHeuristic;
        const status = item.status;

        return {
            ...(item as unknown as Under7TriggerRecord),
            schemaVersion: 1,
            revision:
                typeof item.revision === 'number'
                    ? item.revision
                    : 1,
            occurredDuringCooldown:
                item.occurredDuringCooldown === true,
            previousStatus:
                item.previousStatus === 'CURRENT' ||
                item.previousStatus === 'STALE' ||
                item.previousStatus === 'UNKNOWN'
                    ? item.previousStatus
                    : null,
            persistence:
                item.persistence === 'PERSISTED' ||
                item.persistence === 'MEMORY_ONLY' ||
                item.persistence ===
                    'STORAGE_EXHAUSTED'
                    ? item.persistence
                    : 'PERSISTED',
            storeError:
                typeof item.storeError === 'string'
                    ? item.storeError
                    : null,
            continuityEvidence:
                continuityEvidence ===
                    'VERIFIED_CONTINUOUS' ||
                continuityEvidence ===
                    'VERIFIED_DISCONTINUOUS'
                    ? continuityEvidence
                    : 'UNKNOWN',
            continuityHeuristic:
                continuityHeuristic === 'CONTINUOUS' ||
                continuityHeuristic ===
                    'DISCONTINUOUS'
                    ? continuityHeuristic
                    : 'UNKNOWN',
            status:
                status === 'CURRENT' ||
                status === 'STALE'
                    ? status
                    : 'UNKNOWN',
            unknowns: Array.isArray(item.unknowns)
                ? item.unknowns.filter(
                      (
                          entry,
                      ): entry is string =>
                          typeof entry === 'string',
                  )
                : [],
        };
    }

    private persist(
        record: Under7TriggerRecord,
    ): void {
        if (!this.storage) {
            record.persistence = 'UNAVAILABLE';
            record.storeError =
                'No durable storage is available.';
            this.lastPersistence = 'UNAVAILABLE';
            this.lastPersistenceError =
                record.storeError;
            return;
        }

        try {
            this.storage.setItem(
                this.storageKey,
                JSON.stringify(this.records),
            );

            for (const item of this.records) {
                item.persistence = 'PERSISTED';
                item.storeError = null;
            }

            this.lastPersistence = 'PERSISTED';
            this.lastPersistenceError = null;
        } catch (error) {
            const message = String(error);

            if (isQuotaError(error)) {
                record.persistence =
                    'STORAGE_EXHAUSTED';
                record.storeError = message;
                this.storageExhausted += 1;
                this.lastPersistence =
                    'STORAGE_EXHAUSTED';
            } else {
                record.persistence = 'UNAVAILABLE';
                record.storeError = message;
                this.lastPersistence = 'UNAVAILABLE';
            }

            this.lastPersistenceError = message;
        }
    }
}

export const createUnder7TriggerRecordStore = (
    storage?: Under7RecordStorage | null,
): Under7TriggerRecordStore =>
    new Under7TriggerRecordStore(storage);

/*
 * Kept separate from the class so callers can describe a stored
 * continuity value without importing the whole module graph.
 */
export const isUnder7ContinuityVerified = (
    value: Under7ContinuityEvidence,
): boolean => value === 'VERIFIED_CONTINUOUS';
