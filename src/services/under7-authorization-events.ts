export type Under7AuthorizationEventType =
    | 'AUTH_SESSION_REPLACED'
    | 'AUTH_SESSION_CLEARED'
    | 'AUTHORIZATION_GRANTED'
    | 'AUTHORIZATION_REVOKED'
    | 'AUTHENTICATED_IDENTITY_CHANGED'
    | 'ACCOUNT_TYPE_CHANGED'
    | 'ACCOUNT_LIST_REPLACED'
    | 'SELECTED_ACCOUNT_CHANGED'
    | 'LOGOUT'
    | 'INVALID_TOKEN';

export type Under7AuthorizationEvent = {
    type: Under7AuthorizationEventType;
    revision: number;
};

type Listener = (event: Under7AuthorizationEvent) => void;

let revision = 0;
const listeners = new Set<Listener>();
const pendingEvents: Under7AuthorizationEvent[] = [];
let delivering = false;

export const getUnder7AuthorizationRevision = (): number => revision;

export const subscribeUnder7AuthorizationEvents = (
    listener: Listener,
): (() => void) => {
    listeners.add(listener);
    return () => listeners.delete(listener);
};

export const publishUnder7AuthorizationEvent = (
    type: Under7AuthorizationEventType,
): Under7AuthorizationEvent => {
    const event = { type, revision: ++revision };
    pendingEvents.push(event);

    if (delivering) return event;

    delivering = true;

    try {
        while (pendingEvents.length > 0) {
            const nextEvent = pendingEvents.shift()!;
            const currentListeners = [...listeners];

            currentListeners.forEach(listener => {
                if (!listeners.has(listener)) return;

                try {
                    listener(nextEvent);
                } catch {
                    // A notification failure must not block the mutation.
                }
            });
        }
    } finally {
        delivering = false;
    }

    return event;
};
