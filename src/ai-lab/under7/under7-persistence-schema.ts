import {
    UNDER7_EVIDENCE_DB_NAME,
    UNDER7_EVIDENCE_DB_VERSION,
} from './under7-persistence-types';

export const UNDER7_CLAIMS_STORE = 'claims';
export const UNDER7_OBSERVATIONS_STORE = 'observations';
export const UNDER7_REVISIONS_STORE = 'revisions';
export const UNDER7_META_STORE = 'meta';
export const UNDER7_LIFECYCLE_EVENTS_STORE =
    'lifecycleEvents';
export const UNDER7_LIFECYCLE_EVENT_ID_INDEX =
    'byEventId';

export const UNDER7_OBSERVATION_SIGNATURE_INDEX =
    'bySignature';
export const UNDER7_REVISION_ORIGIN_INDEX = 'byOrigin';

const createSchema = (database: IDBDatabase): void => {
    if (
        !database.objectStoreNames.contains(
            UNDER7_CLAIMS_STORE,
        )
    ) {
        database.createObjectStore(
            UNDER7_CLAIMS_STORE,
            { keyPath: 'triggerId' },
        );
    }

    if (
        !database.objectStoreNames.contains(
            UNDER7_OBSERVATIONS_STORE,
        )
    ) {
        const observations = database.createObjectStore(
            UNDER7_OBSERVATIONS_STORE,
            { keyPath: ['triggerId', 'observationSeq'] },
        );
        observations.createIndex(
            UNDER7_OBSERVATION_SIGNATURE_INDEX,
            ['triggerId', 'observationSignature'],
            { unique: true },
        );
    }

    if (
        !database.objectStoreNames.contains(
            UNDER7_REVISIONS_STORE,
        )
    ) {
        const revisions = database.createObjectStore(
            UNDER7_REVISIONS_STORE,
            { keyPath: ['triggerId', 'revision'] },
        );
        revisions.createIndex(
            UNDER7_REVISION_ORIGIN_INDEX,
            'originOf',
            { unique: true },
        );
    }

    if (
        !database.objectStoreNames.contains(
            UNDER7_META_STORE,
        )
    ) {
        database.createObjectStore(
            UNDER7_META_STORE,
            { keyPath: 'key' },
        );
    }

    if (
        !database.objectStoreNames.contains(
            UNDER7_LIFECYCLE_EVENTS_STORE,
        )
    ) {
        const lifecycleEvents = database.createObjectStore(
            UNDER7_LIFECYCLE_EVENTS_STORE,
            { keyPath: 'sequence' },
        );
        lifecycleEvents.createIndex(
            UNDER7_LIFECYCLE_EVENT_ID_INDEX,
            'eventId',
            { unique: true },
        );
    }
};

export const openUnder7EvidenceDatabase = (
    factory: IDBFactory,
    name = UNDER7_EVIDENCE_DB_NAME,
): Promise<IDBDatabase> =>
    new Promise((resolve, reject) => {
        const request = factory.open(
            name,
            UNDER7_EVIDENCE_DB_VERSION,
        );

        request.onupgradeneeded = () => {
            createSchema(request.result);
        };

        request.onsuccess = () => {
            resolve(request.result);
        };

        request.onerror = () => {
            reject(
                request.error ??
                    new Error(
                        'Under7 evidence database could not be opened.',
                    ),
            );
        };

        request.onblocked = () => {
            reject(
                new Error(
                    'Under7 evidence database upgrade is blocked.',
                ),
            );
        };
    });
