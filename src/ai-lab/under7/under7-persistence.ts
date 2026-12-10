import { Under7PendingJournal } from './under7-pending-journal';
import {
    openUnder7EvidenceDatabase,
    UNDER7_CLAIMS_STORE,
    UNDER7_META_STORE,
    UNDER7_OBSERVATION_SIGNATURE_INDEX,
    UNDER7_OBSERVATIONS_STORE,
    UNDER7_REVISION_ORIGIN_INDEX,
    UNDER7_REVISIONS_STORE,
} from './under7-persistence-schema';
import {
    createUnder7ObservationSignature,
    UNDER7_CHAIN_SCAN_LIMIT,
    UNDER7_EVIDENCE_DB_NAME,
    UNDER7_OBSERVATION_SEQ_CAP,
    Under7ChainState,
    Under7ClaimRow,
    Under7EvidenceSummary,
    Under7IntegrityFailureCode,
    Under7MigrationResult,
    Under7ObservationRow,
    Under7ObserveResult,
    Under7RevisionRow,
    Under7TriggerEvidence,
} from './under7-persistence-types';
import {
    Under7MarketMetadata,
    Under7Trigger,
    Under7TriggerRecord,
} from './under7-types';

const MAX_SEQUENCE = Number.MAX_SAFE_INTEGER;

const requestResult = <T>(
    request: IDBRequest<T>,
): Promise<T> =>
    new Promise((resolve, reject) => {
        request.onsuccess = () => resolve(request.result);
        request.onerror = () =>
            reject(
                request.error ??
                    new Error('IndexedDB request failed.'),
            );
    });

const transactionDone = (
    transaction: IDBTransaction,
): Promise<void> =>
    new Promise((resolve, reject) => {
        transaction.oncomplete = () => resolve();
        transaction.onabort = () =>
            reject(
                transaction.error ??
                    new Error(
                        'Under7 evidence transaction aborted.',
                    ),
            );
        transaction.onerror = () =>
            reject(
                transaction.error ??
                    new Error(
                        'Under7 evidence transaction failed.',
                    ),
            );
    });

const isRetryable = (error: unknown): boolean => {
    if (error === null || typeof error !== 'object') {
        return false;
    }

    const name = (error as { name?: unknown }).name;

    return (
        name === 'ConstraintError' ||
        name === 'AbortError' ||
        name === 'TransactionInactiveError'
    );
};

const aborted = async (
    transaction: IDBTransaction,
    done: Promise<void>,
): Promise<void> => {
    try {
        transaction.abort();
    } catch {
        // The transaction may already be inactive.
    }

    await done.catch(() => undefined);
};

const failureResult = (
    triggerId: string,
    observationSignature: string,
    code: Under7IntegrityFailureCode,
    message: string,
    chainState: Under7ChainState | null = null,
): Under7ObserveResult => ({
    status: 'FAILED_CLOSED',
    triggerId,
    observationSignature,
    observationSeq: null,
    revision: null,
    chainState,
    persisted: false,
    markerStatus: 'NONE',
    integrityFailure: code,
    message,
});

const storageUnavailableResult = (
    triggerId: string,
    observationSignature: string,
    error: unknown,
): Under7ObserveResult => ({
    status: 'STORAGE_UNAVAILABLE',
    triggerId,
    observationSignature,
    observationSeq: null,
    revision: null,
    chainState: null,
    persisted: false,
    markerStatus: 'NONE',
    integrityFailure: null,
    message: String(error),
});

const isSafeSequence = (
    value: unknown,
): value is number =>
    typeof value === 'number' &&
    Number.isSafeInteger(value) &&
    value > 0;

const revisionKindForLegacy = (
    revision: number,
): Under7RevisionRow['kind'] =>
    revision === 1
        ? 'MIGRATED_SINGLE_HEAD'
        : 'MIGRATED_TRUNCATED_HEAD';

const legacyTrigger = (
    record: Under7TriggerRecord,
): Under7Trigger => ({
    id: record.triggerId,
    market: record.market,
    digits: record.digits,
    epochs: record.epochs,
    detectedAtEpoch: record.detectedAtEpoch,
    qualificationDigits: null,
    qualificationComplete:
        record.qualificationComplete,
    runLength: record.runLength,
    occurredDuringCooldown:
        record.occurredDuringCooldown,
    evidenceIntegrity: record.evidenceIntegrity,
    evidenceContinuity: record.continuityEvidence,
    continuityHeuristic:
        record.continuityHeuristic,
    eligibilityVerified:
        record.eligibility.status === 'ELIGIBLE',
    evidenceValid: record.evidenceValid,
    overlapPolicy: record.overlapPolicy,
    identityStatus: record.identityStatus,
});

const legacyMetadata = (
    record: Under7TriggerRecord,
): Under7MarketMetadata => ({
    symbol: record.market,
    name: null,
    market: null,
    pipSize: null,
    exchangeOpen: record.eligibility.exchangeOpen,
    tradingSuspended:
        record.eligibility.tradingSuspended,
    contractSupported:
        record.eligibility.contractSupported,
});

const triggerRange = (
    triggerId: string,
): IDBKeyRange =>
    IDBKeyRange.bound(
        [triggerId, 0],
        [triggerId, MAX_SEQUENCE],
    );

const readAll = async <T>(
    store: IDBObjectStore | IDBIndex,
    range: IDBKeyRange,
    limit = UNDER7_CHAIN_SCAN_LIMIT,
): Promise<T[]> => {
    const values: T[] = [];
    const request = store.openCursor(range);

    return new Promise((resolve, reject) => {
        request.onsuccess = () => {
            const cursor = request.result;

            if (!cursor) {
                resolve(values);
                return;
            }

            values.push(cursor.value as T);

            if (values.length > limit) {
                reject(
                    new Error(
                        'Under7 chain scan limit exceeded.',
                    ),
                );
                return;
            }

            cursor.continue();
        };

        request.onerror = () =>
            reject(
                request.error ??
                    new Error('IndexedDB scan failed.'),
            );
    });
};

const readMaxObservationSeq = async (
    observations: IDBObjectStore,
    triggerId: string,
): Promise<number> => {
    const request = observations.openKeyCursor(
        triggerRange(triggerId),
        'prev',
    );

    return new Promise((resolve, reject) => {
        request.onsuccess = () => {
            const cursor = request.result;

            if (!cursor) {
                resolve(0);
                return;
            }

            const key = cursor.key;

            if (
                !Array.isArray(key) ||
                key.length !== 2 ||
                key[0] !== triggerId ||
                !isSafeSequence(key[1])
            ) {
                reject(
                    new Error(
                        'SEQUENCE_CORRUPT: malformed observation key.',
                    ),
                );
                return;
            }

            resolve(key[1]);
        };

        request.onerror = () =>
            reject(
                request.error ??
                    new Error('IndexedDB key scan failed.'),
            );
    });
};

const validateSequence = async (
    observations: IDBObjectStore,
    triggerId: string,
    maxSeq: number,
): Promise<Under7IntegrityFailureCode | null> => {
    if (maxSeq > UNDER7_OBSERVATION_SEQ_CAP) {
        return 'SEQUENCE_SCAN_LIMIT';
    }

    if (maxSeq === 0) {
        return null;
    }

    const request = observations.openKeyCursor(
        IDBKeyRange.bound(
            [triggerId, 1],
            [triggerId, maxSeq],
        ),
    );

    return new Promise(resolve => {
        let expected = 1;

        request.onsuccess = () => {
            const cursor = request.result;

            if (!cursor) {
                resolve(
                    expected === maxSeq + 1
                        ? null
                        : 'SEQUENCE_CORRUPT',
                );
                return;
            }

            const key = cursor.key;

            if (
                !Array.isArray(key) ||
                key.length !== 2 ||
                key[0] !== triggerId ||
                key[1] !== expected
            ) {
                resolve('SEQUENCE_CORRUPT');
                return;
            }

            expected += 1;

            if (expected > UNDER7_CHAIN_SCAN_LIMIT) {
                resolve('SEQUENCE_SCAN_LIMIT');
                return;
            }

            cursor.continue();
        };

        request.onerror = () => resolve('SEQUENCE_CORRUPT');
    });
};

const validateSequenceRows = (
    observations: readonly Under7ObservationRow[],
    maxSeq: number,
): Under7IntegrityFailureCode | null => {
    if (maxSeq > UNDER7_OBSERVATION_SEQ_CAP) {
        return 'SEQUENCE_SCAN_LIMIT';
    }

    if (observations.length !== maxSeq) {
        return 'SEQUENCE_CORRUPT';
    }

    for (let index = 0; index < observations.length; index += 1) {
        if (
            observations[index].observationSeq !==
            index + 1
        ) {
            return 'SEQUENCE_CORRUPT';
        }
    }

    return null;
};

const readRevisions = async (
    revisions: IDBObjectStore,
    triggerId: string,
): Promise<Under7RevisionRow[]> =>
    readAll<Under7RevisionRow>(
        revisions,
        triggerRange(triggerId),
    );

const validateRevisionReferences = (
    revisions: readonly Under7RevisionRow[],
    maxSeq: number,
): Under7IntegrityFailureCode | null => {
    if (revisions.length > UNDER7_CHAIN_SCAN_LIMIT) {
        return 'SEQUENCE_SCAN_LIMIT';
    }

    for (const revision of revisions) {
        if (
            !isSafeSequence(revision.revision) ||
            !isSafeSequence(revision.observationSeq)
        ) {
            return 'BROKEN_CHAIN_MISSING_OBSERVATION';
        }

        if (revision.observationSeq > maxSeq) {
            return 'BROKEN_CHAIN_MISSING_OBSERVATION';
        }
    }

    return null;
};

const deriveChainState = (
    claim: Under7ClaimRow,
    revisions: readonly Under7RevisionRow[],
): Under7ChainState => {
    if (revisions.length === 0) {
        return 'ORPHAN_CLAIM';
    }

    const origin = revisions.find(
        revision =>
            revision.originOf === claim.triggerId,
    );

    if (!origin) {
        return 'BROKEN';
    }

    if (
        revisions.some(
            revision =>
                revision.kind ===
                'MIGRATED_TRUNCATED_HEAD',
        )
    ) {
        return 'MIGRATED_TRUNCATED_HEAD';
    }

    if (
        revisions.some(
            revision =>
                revision.kind ===
                'MIGRATED_SINGLE_HEAD',
        )
    ) {
        return 'MIGRATED_SINGLE_HEAD';
    }

    const ordered = revisions.slice().sort(
        (left, right) => left.revision - right.revision,
    );
    const last = ordered[ordered.length - 1];

    if (!last || last.revision !== ordered.length) {
        return 'BROKEN';
    }

    for (
        let index = 0;
        index < ordered.length;
        index += 1
    ) {
        const revision = ordered[index];
        const expected = index + 1;

        if (revision.revision !== expected) {
            return 'BROKEN';
        }

        if (expected === 1) {
            if (
                revision.kind !== 'BASELINE' &&
                revision.kind !== 'CORRECTION'
            ) {
                return 'BROKEN';
            }

            if (revision.previousRevision !== null) {
                return 'BROKEN';
            }

            continue;
        }

        if (
            revision.kind !== 'CORRECTION' ||
            revision.previousRevision !==
                expected - 1
        ) {
            return 'BROKEN';
        }
    }

    return 'VERIFIED';
};

const groupRowsByTrigger = <
    T extends { triggerId: string },
>(
    rows: readonly T[],
): Map<string, T[]> => {
    const grouped = new Map<string, T[]>();

    for (const row of rows) {
        const current = grouped.get(row.triggerId);

        if (current) {
            current.push(row);
        } else {
            grouped.set(row.triggerId, [row]);
        }
    }

    return grouped;
};

const isBrokenChain = (
    claim: Under7ClaimRow,
    observations: readonly Under7ObservationRow[],
    revisions: readonly Under7RevisionRow[],
): boolean => {
    const maxSeq =
        observations.length > 0
            ? observations[observations.length - 1]
                  .observationSeq
            : 0;
    const sequenceFailure = validateSequenceRows(
        observations,
        maxSeq,
    );
    const referenceFailure = validateRevisionReferences(
        revisions,
        maxSeq,
    );

    if (sequenceFailure || referenceFailure) {
        return true;
    }

    const state = deriveChainState(claim, revisions);

    return state === 'BROKEN' || state === 'ORPHAN_CLAIM';
};

export interface Under7EvidenceStoreOptions {
    factory?: IDBFactory | null;
    databaseName?: string;
    journal?: Under7PendingJournal | null;
    now?: () => Date;
}

export class Under7EvidenceStore {
    private readonly factory: IDBFactory | null;

    private readonly databaseName: string;

    private readonly journal: Under7PendingJournal | null;

    private readonly now: () => Date;

    private database: IDBDatabase | null = null;

    private opening: Promise<IDBDatabase> | null = null;

    constructor(
        options: Under7EvidenceStoreOptions = {},
    ) {
        this.factory =
            options.factory ??
            (typeof indexedDB !== 'undefined'
                ? indexedDB
                : null);
        this.databaseName =
            options.databaseName ??
            UNDER7_EVIDENCE_DB_NAME;
        this.journal =
            options.journal === undefined
                ? new Under7PendingJournal()
                : options.journal;
        this.now =
            options.now ?? (() => new Date());
    }

    async open(): Promise<void> {
        await this.requireDatabase();
    }

    async close(): Promise<void> {
        if (this.database) {
            this.database.close();
            this.database = null;
            this.opening = null;
        }
    }

    async observe(
        trigger: Under7Trigger,
        metadata: Under7MarketMetadata,
        observedAt = this.now().toISOString(),
    ): Promise<Under7ObserveResult> {
        const observationSignature =
            createUnder7ObservationSignature(
                trigger,
                metadata,
            );
        const journal = this.journal
            ? this.journal.begin(
                  trigger.id,
                  observationSignature,
              )
            : {
                  marker: null,
                  available: true,
                  error: null,
              };

        let result: Under7ObserveResult;

        try {
            await this.requireDatabase();
            result = await this.observeWithRetry(
                trigger,
                metadata,
                observationSignature,
                observedAt,
            );
        } catch (error) {
            result = storageUnavailableResult(
                trigger.id,
                observationSignature,
                error,
            );
        }

        if (
            result.status === 'FAILED_CLOSED' ||
            result.status === 'STORAGE_UNAVAILABLE'
        ) {
            if (journal.marker && this.journal) {
                const rejected = this.journal.markRejected(
                    journal.marker,
                    result.integrityFailure ??
                        result.message ??
                        'Observation rejected.',
                );

                result.markerStatus = rejected
                    ? 'REJECTED'
                    : 'JOURNAL_UNAVAILABLE';
            } else {
                result.markerStatus = journal.available
                    ? 'REJECTED'
                    : 'JOURNAL_UNAVAILABLE';
            }

            return result;
        }

        if (journal.marker && this.journal) {
            result.markerStatus = this.journal.clear(
                journal.marker,
            )
                ? 'CLEARED'
                : 'PERSISTED_MARKER_STALE';
        } else {
            result.markerStatus = journal.available
                ? 'NONE'
                : 'JOURNAL_UNAVAILABLE';
        }

        return result;
    }

    async migrateLegacyRecords(
        records: readonly Under7TriggerRecord[],
    ): Promise<Under7MigrationResult> {
        await this.requireDatabase();

        const result: Under7MigrationResult = {
            imported: 0,
            duplicates: 0,
            conflicts: 0,
            orphans: 0,
            failed: 0,
            results: [],
        };

        for (const record of records) {
            const outcome = await this.migrateLegacyRecord(
                record,
            );

            result.results.push({
                triggerId: record.triggerId,
                status: outcome.status,
                message: outcome.message,
            });

            if (outcome.status === 'IMPORTED') {
                result.imported += 1;
            } else if (outcome.status === 'DUPLICATE') {
                result.duplicates += 1;
            } else if (outcome.status === 'CONFLICT') {
                result.conflicts += 1;
            } else if (outcome.status === 'ORPHAN') {
                result.orphans += 1;
            } else {
                result.failed += 1;
            }
        }

        return result;
    }

    async getTriggerEvidence(
        triggerId: string,
    ): Promise<Under7TriggerEvidence> {
        const database = await this.requireDatabase();
        const transaction = database.transaction(
            [
                UNDER7_CLAIMS_STORE,
                UNDER7_OBSERVATIONS_STORE,
                UNDER7_REVISIONS_STORE,
            ],
            'readonly',
        );
        const done = transactionDone(transaction);
        const claims = transaction.objectStore(
            UNDER7_CLAIMS_STORE,
        );
        const observations = transaction.objectStore(
            UNDER7_OBSERVATIONS_STORE,
        );
        const revisionsStore = transaction.objectStore(
            UNDER7_REVISIONS_STORE,
        );

        try {
            const claim = (await requestResult(
                claims.get(triggerId),
            )) as Under7ClaimRow | undefined;
            const observationsForTrigger =
                await readAll<Under7ObservationRow>(
                    observations,
                    triggerRange(triggerId),
                );
            const revisions = await readRevisions(
                revisionsStore,
                triggerId,
            );

            await done;

            if (!claim) {
                if (
                    observationsForTrigger.length > 0 ||
                    revisions.length > 0
                ) {
                    return {
                        claim: null,
                        observations:
                            observationsForTrigger,
                        revisions,
                        chainState: null,
                        integrityFailure:
                            'ORPHAN_RECORD',
                    };
                }

                return {
                    claim: null,
                    observations: [],
                    revisions: [],
                    chainState: null,
                    integrityFailure: null,
                };
            }

            const maxSeq =
                observationsForTrigger.length > 0
                    ? observationsForTrigger[
                          observationsForTrigger.length -
                              1
                      ].observationSeq
                    : 0;
            const sequenceFailure =
                validateSequenceRows(
                    observationsForTrigger,
                    maxSeq,
                );
            const referenceFailure =
                validateRevisionReferences(
                    revisions,
                    maxSeq,
                );

            if (sequenceFailure || referenceFailure) {
                return {
                    claim,
                    observations:
                        observationsForTrigger,
                    revisions,
                    chainState: 'BROKEN',
                    integrityFailure:
                        sequenceFailure ??
                        referenceFailure,
                };
            }

            return {
                claim,
                observations: observationsForTrigger,
                revisions,
                chainState: deriveChainState(
                    claim,
                    revisions,
                ),
                integrityFailure: null,
            };
        } catch (error) {
            await done.catch(() => undefined);
            throw error;
        }
    }

    async getSummary(): Promise<Under7EvidenceSummary> {
        const database = await this.requireDatabase();
        const transaction = database.transaction(
            [
                UNDER7_CLAIMS_STORE,
                UNDER7_OBSERVATIONS_STORE,
                UNDER7_REVISIONS_STORE,
            ],
            'readonly',
        );
        const done = transactionDone(transaction);
        const claims = transaction.objectStore(
            UNDER7_CLAIMS_STORE,
        );
        const observations = transaction.objectStore(
            UNDER7_OBSERVATIONS_STORE,
        );
        const revisions = transaction.objectStore(
            UNDER7_REVISIONS_STORE,
        );

        try {
            const claimRows =
                await readAll<Under7ClaimRow>(
                    claims,
                    IDBKeyRange.lowerBound(''),
                );
            const observationRows =
                await readAll<Under7ObservationRow>(
                    observations,
                    IDBKeyRange.lowerBound([
                        '',
                        0,
                    ]),
                );
            const revisionRows =
                await readAll<Under7RevisionRow>(
                    revisions,
                    IDBKeyRange.lowerBound(['', 0]),
                );

            await done;

            const observationsByTrigger =
                groupRowsByTrigger(observationRows);
            const revisionsByTrigger =
                groupRowsByTrigger(revisionRows);
            const brokenChains = claimRows.filter(claim =>
                isBrokenChain(
                    claim,
                    observationsByTrigger.get(
                        claim.triggerId,
                    ) ?? [],
                    revisionsByTrigger.get(
                        claim.triggerId,
                    ) ?? [],
                ),
            ).length;

            return {
                claims: claimRows.length,
                observations: observationRows.length,
                revisions: revisionRows.length,
                baselines: observationRows.filter(
                    observation =>
                        observation.reviewState ===
                        'BASELINE',
                ).length,
                conflicts: observationRows.filter(
                    observation =>
                        observation.reviewState ===
                        'CONFLICT',
                ).length,
                migratedHeads: observationRows.filter(
                    observation =>
                        observation.reviewState ===
                        'MIGRATED_HEAD',
                ).length,
                corrections: revisionRows.filter(
                    revision =>
                        revision.kind === 'CORRECTION',
                ).length,
                brokenChains,
            };
        } catch (error) {
            await done.catch(() => undefined);
            throw error;
        }
    }

    async hasObservationSignature(
        triggerId: string,
        observationSignature: string,
    ): Promise<boolean> {
        const database = await this.requireDatabase();
        const transaction = database.transaction(
            UNDER7_OBSERVATIONS_STORE,
            'readonly',
        );
        const done = transactionDone(transaction);
        const observations = transaction.objectStore(
            UNDER7_OBSERVATIONS_STORE,
        );

        try {
            const row = await requestResult(
                observations
                    .index(
                        UNDER7_OBSERVATION_SIGNATURE_INDEX,
                    )
                    .getKey([
                        triggerId,
                        observationSignature,
                    ]),
            );

            await done;

            return row !== undefined;
        } catch (error) {
            await done.catch(() => undefined);
            throw error;
        }
    }

    async reconcileJournal(): Promise<void> {
        if (!this.journal) {
            return;
        }

        await this.requireDatabase();

        await this.journal.reconcile(marker =>
            this.hasObservationSignature(
                marker.triggerId,
                marker.observationSignature,
            ),
        );
    }

    private async requireDatabase(): Promise<IDBDatabase> {
        if (this.database) {
            return this.database;
        }

        if (!this.factory) {
            throw new Error(
                'IndexedDB is unavailable for Under7 evidence.',
            );
        }

        if (!this.opening) {
            this.opening =
                openUnder7EvidenceDatabase(
                    this.factory,
                    this.databaseName,
                );
        }

        this.database = await this.opening;

        return this.database;
    }

    private async observeWithRetry(
        trigger: Under7Trigger,
        metadata: Under7MarketMetadata,
        observationSignature: string,
        observedAt: string,
    ): Promise<Under7ObserveResult> {
        let lastError: unknown = null;

        for (let attempt = 0; attempt < 2; attempt += 1) {
            try {
                return await this.observeTransaction(
                    trigger,
                    metadata,
                    observationSignature,
                    observedAt,
                );
            } catch (error) {
                lastError = error;

                if (!isRetryable(error)) {
                    throw error;
                }
            }
        }

        throw lastError;
    }

    private async observeTransaction(
        trigger: Under7Trigger,
        metadata: Under7MarketMetadata,
        observationSignature: string,
        observedAt: string,
    ): Promise<Under7ObserveResult> {
        const database = await this.requireDatabase();
        const transaction = database.transaction(
            [
                UNDER7_CLAIMS_STORE,
                UNDER7_OBSERVATIONS_STORE,
                UNDER7_REVISIONS_STORE,
            ],
            'readwrite',
        );
        const done = transactionDone(transaction);
        const claims = transaction.objectStore(
            UNDER7_CLAIMS_STORE,
        );
        const observations = transaction.objectStore(
            UNDER7_OBSERVATIONS_STORE,
        );
        const revisions = transaction.objectStore(
            UNDER7_REVISIONS_STORE,
        );

        try {
            const claim = (await requestResult(
                claims.get(trigger.id),
            )) as Under7ClaimRow | undefined;
            const anyObservation = await requestResult(
                observations.openKeyCursor(
                    triggerRange(trigger.id),
                ),
            );
            const anyRevision = await requestResult(
                revisions.openKeyCursor(
                    triggerRange(trigger.id),
                ),
            );
            const origin = await requestResult(
                revisions
                    .index(UNDER7_REVISION_ORIGIN_INDEX)
                    .getKey(trigger.id),
            );

            if (!claim) {
                if (
                    anyObservation ||
                    anyRevision ||
                    origin !== undefined
                ) {
                    await aborted(transaction, done);

                    return failureResult(
                        trigger.id,
                        observationSignature,
                        'ORPHAN_RECORD',
                        'Observations or revisions exist without a claim.',
                    );
                }

                const claimRow: Under7ClaimRow = {
                    triggerId: trigger.id,
                    market: trigger.market,
                    createdAt: observedAt,
                    originRevision: 1,
                    originObservationSeq: 1,
                };
                const observationRow: Under7ObservationRow =
                    {
                        triggerId: trigger.id,
                        observationSeq: 1,
                        observationSignature,
                        reviewState: 'BASELINE',
                        observedAt,
                        chainStateAtWrite:
                            'VERIFIED',
                        trigger,
                        metadata,
                        status: this.statusFor(
                            trigger,
                            metadata,
                        ),
                        persistence: 'PERSISTED',
                    };
                const revisionRow: Under7RevisionRow = {
                    triggerId: trigger.id,
                    revision: 1,
                    kind: 'BASELINE',
                    originOf: trigger.id,
                    previousRevision: null,
                    previousStatus: null,
                    observationSeq: 1,
                    status: observationRow.status,
                    statusSource: 'DERIVED',
                    authorization: null,
                    unretainedRevisionSpan: 0,
                    createdAt: observedAt,
                };

                claims.add(claimRow);
                observations.add(observationRow);
                revisions.add(revisionRow);

                await done;

                return {
                    status: 'BASELINE',
                    triggerId: trigger.id,
                    observationSignature,
                    observationSeq: 1,
                    revision: 1,
                    chainState: 'VERIFIED',
                    persisted: true,
                    markerStatus: 'NONE',
                    integrityFailure: null,
                    message: null,
                };
            }

            const duplicate = await requestResult(
                observations
                    .index(
                        UNDER7_OBSERVATION_SIGNATURE_INDEX,
                    )
                    .get([
                        trigger.id,
                        observationSignature,
                    ]),
            );

            if (duplicate) {
                await done;

                return {
                    status: 'DUPLICATE',
                    triggerId: trigger.id,
                    observationSignature,
                    observationSeq: null,
                    revision: null,
                    chainState: null,
                    persisted: true,
                    markerStatus: 'NONE',
                    integrityFailure: null,
                    message: null,
                };
            }

            const maxSeq = await readMaxObservationSeq(
                observations,
                trigger.id,
            );
            const sequenceFailure = await validateSequence(
                observations,
                trigger.id,
                maxSeq,
            );

            if (sequenceFailure) {
                await aborted(transaction, done);

                return failureResult(
                    trigger.id,
                    observationSignature,
                    sequenceFailure,
                    'Observation sequence integrity failed.',
                );
            }

            const revisionRows = await readRevisions(
                revisions,
                trigger.id,
            );
            const referenceFailure =
                validateRevisionReferences(
                    revisionRows,
                    maxSeq,
                );

            if (referenceFailure) {
                await aborted(transaction, done);

                return failureResult(
                    trigger.id,
                    observationSignature,
                    referenceFailure,
                    'A revision references a missing observation sequence.',
                );
            }

            const nextSeq = maxSeq + 1;

            if (
                !Number.isSafeInteger(nextSeq) ||
                nextSeq > UNDER7_OBSERVATION_SEQ_CAP
            ) {
                await aborted(transaction, done);

                return failureResult(
                    trigger.id,
                    observationSignature,
                    'SEQUENCE_EXHAUSTED',
                    'The observation sequence cap was reached.',
                );
            }

            const chainState = deriveChainState(
                claim,
                revisionRows,
            );
            const observationRow: Under7ObservationRow =
                {
                    triggerId: trigger.id,
                    observationSeq: nextSeq,
                    observationSignature,
                    reviewState: 'CONFLICT',
                    observedAt,
                    chainStateAtWrite: chainState,
                    trigger,
                    metadata,
                    status: this.statusFor(
                        trigger,
                        metadata,
                    ),
                    persistence: 'PERSISTED',
                };

            observations.add(observationRow);

            await done;

            return {
                status: 'CONFLICT',
                triggerId: trigger.id,
                observationSignature,
                observationSeq: nextSeq,
                revision: null,
                chainState,
                persisted: true,
                markerStatus: 'NONE',
                integrityFailure: null,
                message: null,
            };
        } catch (error) {
            await done.catch(() => undefined);
            throw error;
        }
    }

    private async migrateLegacyRecord(
        record: Under7TriggerRecord,
    ): Promise<{
        status:
            | 'IMPORTED'
            | 'DUPLICATE'
            | 'CONFLICT'
            | 'ORPHAN'
            | 'FAILED';
        message: string | null;
    }> {
        if (
            typeof record !== 'object' ||
            record === null ||
            typeof record.triggerId !== 'string' ||
            !isSafeSequence(record.revision) ||
            !Array.isArray(record.digits) ||
            record.digits.length !== 3 ||
            !Array.isArray(record.epochs) ||
            record.epochs.length !== 3
        ) {
            return {
                status: 'FAILED',
                message: 'MIGRATION_INVALID_HEAD',
            };
        }

        const trigger = legacyTrigger(record);
        const metadata = legacyMetadata(record);
        const observationSignature =
            createUnder7ObservationSignature(
                trigger,
                metadata,
            );

        try {
            return await this.migrateTransaction(
                record,
                trigger,
                metadata,
                observationSignature,
            );
        } catch (error) {
            return {
                status: 'FAILED',
                message: String(error),
            };
        }
    }

    private async migrateTransaction(
        record: Under7TriggerRecord,
        trigger: Under7Trigger,
        metadata: Under7MarketMetadata,
        observationSignature: string,
    ): Promise<{
        status:
            | 'IMPORTED'
            | 'DUPLICATE'
            | 'CONFLICT'
            | 'ORPHAN'
            | 'FAILED';
        message: string | null;
    }> {
        const database = await this.requireDatabase();
        const transaction = database.transaction(
            [
                UNDER7_CLAIMS_STORE,
                UNDER7_OBSERVATIONS_STORE,
                UNDER7_REVISIONS_STORE,
                UNDER7_META_STORE,
            ],
            'readwrite',
        );
        const done = transactionDone(transaction);
        const claims = transaction.objectStore(
            UNDER7_CLAIMS_STORE,
        );
        const observations = transaction.objectStore(
            UNDER7_OBSERVATIONS_STORE,
        );
        const revisions = transaction.objectStore(
            UNDER7_REVISIONS_STORE,
        );
        const now = this.now().toISOString();

        try {
            const claim = (await requestResult(
                claims.get(trigger.id),
            )) as Under7ClaimRow | undefined;
            const anyObservation = await requestResult(
                observations.openKeyCursor(
                    triggerRange(trigger.id),
                ),
            );
            const anyRevision = await requestResult(
                revisions.openKeyCursor(
                    triggerRange(trigger.id),
                ),
            );
            const origin = await requestResult(
                revisions
                    .index(UNDER7_REVISION_ORIGIN_INDEX)
                    .getKey(trigger.id),
            );

            if (!claim) {
                if (
                    anyObservation ||
                    anyRevision ||
                    origin !== undefined
                ) {
                    await aborted(transaction, done);

                    return {
                        status: 'ORPHAN',
                        message:
                            'MIGRATION_ORPHAN_RECORD',
                    };
                }

                const claimRow: Under7ClaimRow = {
                    triggerId: trigger.id,
                    market: trigger.market,
                    createdAt: now,
                    originRevision: record.revision,
                    originObservationSeq: 1,
                };
                const observationRow: Under7ObservationRow =
                    {
                        triggerId: trigger.id,
                        observationSeq: 1,
                        observationSignature,
                        reviewState: 'MIGRATED_HEAD',
                        observedAt: now,
                        chainStateAtWrite:
                            revisionKindForLegacy(
                                record.revision,
                            ) ===
                            'MIGRATED_SINGLE_HEAD'
                                ? 'MIGRATED_SINGLE_HEAD'
                                : 'MIGRATED_TRUNCATED_HEAD',
                        trigger,
                        metadata,
                        status: record.status,
                        persistence: 'PERSISTED',
                    };
                const revisionRow: Under7RevisionRow = {
                    triggerId: trigger.id,
                    revision: record.revision,
                    kind: revisionKindForLegacy(
                        record.revision,
                    ),
                    originOf: trigger.id,
                    previousRevision: null,
                    previousStatus: null,
                    observationSeq: 1,
                    status: record.status,
                    statusSource: 'LEGACY',
                    authorization: null,
                    unretainedRevisionSpan:
                        Math.max(
                            0,
                            record.revision - 1,
                        ),
                    createdAt: now,
                };

                claims.add(claimRow);
                observations.add(observationRow);
                revisions.add(revisionRow);

                await done;

                return {
                    status: 'IMPORTED',
                    message: null,
                };
            }

            const duplicate = await requestResult(
                observations
                    .index(
                        UNDER7_OBSERVATION_SIGNATURE_INDEX,
                    )
                    .get([
                        trigger.id,
                        observationSignature,
                    ]),
            );

            if (duplicate) {
                await done;

                return {
                    status: 'DUPLICATE',
                    message: null,
                };
            }

            const maxSeq = await readMaxObservationSeq(
                observations,
                trigger.id,
            );
            const sequenceFailure = await validateSequence(
                observations,
                trigger.id,
                maxSeq,
            );
            const revisionRows = await readRevisions(
                revisions,
                trigger.id,
            );
            const referenceFailure =
                validateRevisionReferences(
                    revisionRows,
                    maxSeq,
                );

            if (sequenceFailure || referenceFailure) {
                await aborted(transaction, done);

                return {
                    status: 'FAILED',
                    message:
                        sequenceFailure ??
                        referenceFailure,
                };
            }

            const nextSeq = maxSeq + 1;

            if (
                !Number.isSafeInteger(nextSeq) ||
                nextSeq > UNDER7_OBSERVATION_SEQ_CAP
            ) {
                await aborted(transaction, done);

                return {
                    status: 'FAILED',
                    message: 'SEQUENCE_EXHAUSTED',
                };
            }

            const observationRow: Under7ObservationRow =
                {
                    triggerId: trigger.id,
                    observationSeq: nextSeq,
                    observationSignature,
                    reviewState: 'CONFLICT',
                    observedAt: now,
                    chainStateAtWrite:
                        deriveChainState(
                            claim,
                            revisionRows,
                        ),
                    trigger,
                    metadata,
                    status: record.status,
                    persistence: 'PERSISTED',
                };

            observations.add(observationRow);

            await done;

            return {
                status: 'CONFLICT',
                message: null,
            };
        } catch (error) {
            await done.catch(() => undefined);

            return {
                status: 'FAILED',
                message: String(error),
            };
        }
    }

    private statusFor(
        trigger: Under7Trigger,
        metadata: Under7MarketMetadata,
    ): Under7TriggerRecord['status'] {
        if (trigger.evidenceContinuity === 'UNKNOWN') {
            return 'UNKNOWN';
        }

        if (
            trigger.evidenceContinuity ===
                'VERIFIED_DISCONTINUOUS' ||
            trigger.eligibilityVerified !== true ||
            trigger.evidenceValid !== true ||
            metadata.exchangeOpen === false ||
            metadata.tradingSuspended === true ||
            metadata.contractSupported !== true
        ) {
            return 'STALE';
        }

        return 'CURRENT';
    }
}

export const createUnder7EvidenceStore = (
    options: Under7EvidenceStoreOptions = {},
): Under7EvidenceStore =>
    new Under7EvidenceStore(options);
