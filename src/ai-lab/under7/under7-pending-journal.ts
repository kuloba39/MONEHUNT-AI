export const UNDER7_PENDING_JOURNAL_PREFIX =
    'under7.journal.v1.';

export type Under7JournalMarkerStatus =
    | 'PENDING'
    | 'UNCONFIRMED'
    | 'RECONCILED'
    | 'LOST'
    | 'REJECTED';

export interface Under7JournalMarker {
    markerId: string;
    writerId: string;
    triggerId: string;
    observationSignature: string;
    createdAt: string;
    status: Under7JournalMarkerStatus;
    reason: string | null;
    attempts: number;
}

export interface Under7JournalStorage {
    readonly length: number;
    getItem(key: string): string | null;
    setItem(key: string, value: string): void;
    removeItem(key: string): void;
    key(index: number): string | null;
}

export interface Under7JournalBeginResult {
    marker: Under7JournalMarker | null;
    available: boolean;
    error: string | null;
}

export interface Under7JournalReconcileResult {
    reconciled: number;
    confirmedPending: number;
    lost: number;
    retainedRejected: number;
    unreadable: number;
}

const fallbackId = (prefix: string): string =>
    `${prefix}-${Date.now().toString(36)}-${Math.random()
        .toString(36)
        .slice(2, 12)}`;

const createId = (prefix: string): string => {
    try {
        if (
            typeof crypto !== 'undefined' &&
            typeof crypto.randomUUID === 'function'
        ) {
            return `${prefix}-${crypto.randomUUID()}`;
        }
    } catch {
        // Fall through to the deterministic-enough local id.
    }

    return fallbackId(prefix);
};

const resolveDefaultStorage = ():
    | Under7JournalStorage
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

const markerKey = (
    writerId: string,
    markerId: string,
): string =>
    `${UNDER7_PENDING_JOURNAL_PREFIX}${writerId}.${markerId}`;

const parseMarker = (
    raw: string | null,
): Under7JournalMarker | null => {
    if (!raw) {
        return null;
    }

    try {
        const value = JSON.parse(raw);

        if (
            value === null ||
            typeof value !== 'object' ||
            typeof value.markerId !== 'string' ||
            typeof value.writerId !== 'string' ||
            typeof value.triggerId !== 'string' ||
            typeof value.observationSignature !==
                'string' ||
            typeof value.createdAt !== 'string' ||
            (value.status !== 'PENDING' &&
                value.status !== 'UNCONFIRMED' &&
                value.status !== 'RECONCILED' &&
                value.status !== 'LOST' &&
                value.status !== 'REJECTED')
        ) {
            return null;
        }

        return {
            markerId: value.markerId,
            writerId: value.writerId,
            triggerId: value.triggerId,
            observationSignature:
                value.observationSignature,
            createdAt: value.createdAt,
            status: value.status,
            reason:
                typeof value.reason === 'string'
                    ? value.reason
                    : null,
            attempts:
                typeof value.attempts === 'number' &&
                Number.isSafeInteger(value.attempts) &&
                value.attempts >= 0
                    ? value.attempts
                    : 0,
        };
    } catch {
        return null;
    }
};

export class Under7PendingJournal {
    private readonly storage: Under7JournalStorage | null;

    private readonly writerId: string;

    private readonly now: () => Date;

    private readonly graceMs: number;

    constructor(
        storage: Under7JournalStorage | null =
            resolveDefaultStorage(),
        options: {
            writerId?: string;
            now?: () => Date;
            graceMs?: number;
        } = {},
    ) {
        this.storage = storage;
        this.writerId =
            options.writerId ?? createId('writer');
        this.now = options.now ?? (() => new Date());
        this.graceMs =
            options.graceMs ?? 30_000;
    }

    begin(
        triggerId: string,
        observationSignature: string,
    ): Under7JournalBeginResult {
        if (!this.storage) {
            return {
                marker: null,
                available: false,
                error:
                    'Pending journal storage is unavailable.',
            };
        }

        const marker: Under7JournalMarker = {
            markerId: createId('marker'),
            writerId: this.writerId,
            triggerId,
            observationSignature,
            createdAt: this.now().toISOString(),
            status: 'PENDING',
            reason: null,
            attempts: 1,
        };

        try {
            this.write(marker);

            return {
                marker,
                available: true,
                error: null,
            };
        } catch (error) {
            return {
                marker: null,
                available: false,
                error: String(error),
            };
        }
    }

    markRejected(
        marker: Under7JournalMarker,
        reason: string,
    ): boolean {
        return this.update({
            ...marker,
            status: 'REJECTED',
            reason,
            attempts: marker.attempts + 1,
        });
    }

    markLost(
        marker: Under7JournalMarker,
        reason: string,
    ): boolean {
        return this.update({
            ...marker,
            status: 'LOST',
            reason,
            attempts: marker.attempts + 1,
        });
    }

    markUnconfirmed(
        marker: Under7JournalMarker,
    ): boolean {
        return this.update({
            ...marker,
            status: 'UNCONFIRMED',
            attempts: marker.attempts + 1,
        });
    }

    clear(marker: Under7JournalMarker): boolean {
        if (!this.storage) {
            return false;
        }

        try {
            this.storage.removeItem(
                markerKey(
                    marker.writerId,
                    marker.markerId,
                ),
            );

            return true;
        } catch {
            return false;
        }
    }

    list(): Under7JournalMarker[] {
        if (!this.storage) {
            return [];
        }

        const markers: Under7JournalMarker[] = [];

        try {
            for (
                let index = 0;
                index < this.storage.length;
                index += 1
            ) {
                const key = this.storage.key(index);

                if (
                    !key ||
                    !key.startsWith(
                        UNDER7_PENDING_JOURNAL_PREFIX,
                    )
                ) {
                    continue;
                }

                const marker = parseMarker(
                    this.storage.getItem(key),
                );

                if (marker) {
                    markers.push(marker);
                }
            }
        } catch {
            return markers;
        }

        return markers;
    }

    async reconcile(
        lookup: (
            marker: Under7JournalMarker,
        ) => Promise<boolean>,
    ): Promise<Under7JournalReconcileResult> {
        const result: Under7JournalReconcileResult = {
            reconciled: 0,
            confirmedPending: 0,
            lost: 0,
            retainedRejected: 0,
            unreadable: 0,
        };

        for (const marker of this.list()) {
            if (marker.status === 'REJECTED') {
                result.retainedRejected += 1;
                continue;
            }

            let found = false;

            try {
                found = await lookup(marker);
            } catch {
                result.unreadable += 1;
                continue;
            }

            if (found) {
                if (this.clear(marker)) {
                    result.reconciled += 1;
                }
                continue;
            }

            const createdAt = Date.parse(
                marker.createdAt,
            );
            const age = Number.isFinite(createdAt)
                ? this.now().getTime() - createdAt
                : Number.POSITIVE_INFINITY;

            if (age >= this.graceMs) {
                if (this.markLost(
                    marker,
                    'Marker outlived the reconciliation grace period.',
                )) {
                    result.lost += 1;
                }
            } else if (this.markUnconfirmed(marker)) {
                result.confirmedPending += 1;
            }
        }

        return result;
    }

    private update(
        marker: Under7JournalMarker,
    ): boolean {
        if (!this.storage) {
            return false;
        }

        try {
            this.write(marker);
            return true;
        } catch {
            return false;
        }
    }

    private write(marker: Under7JournalMarker): void {
        if (!this.storage) {
            throw new Error(
                'Pending journal storage is unavailable.',
            );
        }

        this.storage.setItem(
            markerKey(
                marker.writerId,
                marker.markerId,
            ),
            JSON.stringify(marker),
        );
    }
}
