import { getAuthInfo } from '../../external/deriv-core/auth/storage';
import {
    CONNECTION_STATUS,
    account_list$,
    authData$,
    connectionStatus$,
    isAuthorized$,
} from '../../external/bot-skeleton/services/api/observables/connection-status-stream';
import { DerivWSAccountsService } from '../../services/derivws-accounts.service';
import type { DerivAccount } from '../../services/derivws-accounts.service';
import {
    subscribeUnder7AuthorizationEvents,
    type Under7AuthorizationEventType,
} from '../../services/under7-authorization-events';

export type Under7DemoVerificationStatus =
    | 'VERIFIED_DEMO'
    | 'REAL_ACCOUNT'
    | 'MISSING_METADATA'
    | 'STALE_RESPONSE'
    | 'WRONG_SESSION'
    | 'DUPLICATE_ACCOUNT'
    | 'MALFORMED_RESPONSE'
    | 'REQUEST_FAILED';

export type Under7DemoVerificationResult = {
    status: Under7DemoVerificationStatus;
    loginid: string | null;
    reason: string;
    expiresAt: number | null;
};

type SessionSnapshot = {
    authorized: boolean;
    authenticatedLoginid: string | null;
    selectedLoginid: string | null;
    token: string | null;
    expiresAt: number | null;
    generation: number;
};

type Listener = (result: Under7DemoVerificationResult | null) => void;

const nowSeconds = () => Math.floor(Date.now() / 1000);

/*
 * account_type is derived presentation metadata. No authorization path writes
 * it without also publishing a session, selected-account or identity change,
 * so an account_type-only notification must not invalidate fresh evidence.
 * It remains published for presentation consumers.
 */
const authorizationRelevantEvents = new Set<Under7AuthorizationEventType>([
    'AUTH_SESSION_REPLACED',
    'AUTH_SESSION_CLEARED',
    'AUTHORIZATION_GRANTED',
    'AUTHORIZATION_REVOKED',
    'AUTHENTICATED_IDENTITY_CHANGED',
    'ACCOUNT_LIST_REPLACED',
    'SELECTED_ACCOUNT_CHANGED',
    'LOGOUT',
    'INVALID_TOKEN',
]);

const isAuthorizationRelevantEvent = (
    type: Under7AuthorizationEventType,
): boolean => authorizationRelevantEvents.has(type);

class Under7AuthorizationGeneration {
    private value = 0;
    private readonly listeners = new Set<() => void>();
    private readonly subscriptions: Array<{ unsubscribe: () => void }> = [];

    constructor() {
        this.subscriptions.push(
            isAuthorized$.subscribe(() => this.bump()),
            authData$.subscribe(() => this.bump()),
            account_list$.subscribe(() => this.bump()),
            connectionStatus$.subscribe(() => this.bump()),
        );

        this.subscriptions.push({
            unsubscribe: subscribeUnder7AuthorizationEvents(event => {
                if (isAuthorizationRelevantEvent(event.type)) {
                    this.bump();
                }
            }),
        });

        if (typeof window !== 'undefined') {
            window.addEventListener('storage', this.handleStorage);
        }
    }

    get current(): number {
        return this.value;
    }

    subscribe(listener: () => void): () => void {
        this.listeners.add(listener);
        return () => this.listeners.delete(listener);
    }

    private readonly handleStorage = (event: StorageEvent): void => {
        if (
            event.key === 'active_loginid' ||
            event.key === 'auth_info' ||
            event.key === 'session_token'
        ) {
            this.bump();
        }
    };

    private bump(): void {
        this.value += 1;
        this.listeners.forEach(listener => listener());
    }
}

const authorizationGeneration = new Under7AuthorizationGeneration();

export class Under7DemoAccountVerificationService {
    private currentResult: Under7DemoVerificationResult | null = null;
    private requestCounter = 0;
    private invalidationCounter = 0;
    private expiryTimer: ReturnType<typeof setTimeout> | null = null;
    private readonly listeners = new Set<Listener>();
    private readonly authorizationUnsubscribe: () => void;
    private readonly pendingControllers = new Map<number, AbortController>();

    constructor() {
        this.authorizationUnsubscribe = authorizationGeneration.subscribe(() =>
            this.invalidate(),
        );
    }

    dispose(): void {
        this.resetForPageUnmount();
        this.authorizationUnsubscribe();
        this.listeners.clear();
    }

    resetForPageUnmount(): void {
        this.invalidationCounter += 1;
        this.pendingControllers.forEach(controller => controller.abort());
        this.pendingControllers.clear();
        if (this.expiryTimer) clearTimeout(this.expiryTimer);
        this.expiryTimer = null;
        this.currentResult = null;
        this.emit();
    }

    getResult(): Under7DemoVerificationResult | null {
        return this.currentResult;
    }

    /**
     * Returns the current result only while a successful result is still
     * fresh. Expired evidence is demoted synchronously so a delayed page
     * timer can never leave VERIFIED_DEMO usable after authorization expiry.
     */
    getFreshResult(): Under7DemoVerificationResult | null {
        const result = this.currentResult;

        if (!result) return null;

        if (
            result.status === 'VERIFIED_DEMO' &&
            (!Number.isSafeInteger(result.expiresAt) ||
                (result.expiresAt as number) <= nowSeconds())
        ) {
            this.invalidate('VERIFICATION_EXPIRED');
        }

        return this.currentResult;
    }

    subscribe(listener: Listener): () => void {
        this.listeners.add(listener);
        listener(this.currentResult);
        return () => this.listeners.delete(listener);
    }

    invalidate(reason = 'AUTHORIZATION_SESSION_CHANGED'): void {
        this.invalidationCounter += 1;
        if (this.expiryTimer) {
            clearTimeout(this.expiryTimer);
            this.expiryTimer = null;
        }
        this.pendingControllers.forEach(controller => controller.abort());
        this.pendingControllers.clear();
        if (this.currentResult) {
            this.currentResult = {
                ...this.currentResult,
                status: 'STALE_RESPONSE',
                reason,
            };
            this.emit();
        }
    }

    async verify(): Promise<Under7DemoVerificationResult> {
        const requestId = ++this.requestCounter;
        const invalidationAtStart = this.invalidationCounter;
        const snapshot = this.snapshot();

        if (!this.isValidSnapshot(snapshot)) {
            return this.finish(requestId, {
                status: 'WRONG_SESSION',
                loginid: snapshot.selectedLoginid,
                reason: 'A valid authenticated session is required.',
                expiresAt: snapshot.expiresAt,
            });
        }

        const controller = new AbortController();
        this.pendingControllers.set(requestId, controller);

        try {
            const accounts = await this.fetchWithTimeout(
                snapshot.token!,
                controller.signal,
            );
            const current = this.snapshot();

            if (
                requestId !== this.requestCounter ||
                invalidationAtStart !== this.invalidationCounter ||
                !this.sameSession(snapshot, current)
            ) {
                return this.finish(requestId, {
                    status: 'STALE_RESPONSE',
                    loginid: snapshot.selectedLoginid,
                    reason: 'The verification response belongs to an older session.',
                    expiresAt: current.expiresAt,
                }, invalidationAtStart);
            }

            return this.finish(requestId, this.evaluateAccounts(accounts, snapshot));
        } catch (error) {
            const current = this.snapshot();
            if (
                requestId !== this.requestCounter ||
                invalidationAtStart !== this.invalidationCounter ||
                !this.sameSession(snapshot, current)
            ) {
                return this.finish(requestId, {
                    status: 'STALE_RESPONSE',
                    loginid: snapshot.selectedLoginid,
                    reason: 'The verification request completed after session invalidation.',
                    expiresAt: current.expiresAt,
                }, invalidationAtStart);
            }

            return this.finish(requestId, {
                status: error instanceof Error && error.message.includes('malformed')
                    ? 'MALFORMED_RESPONSE'
                    : 'REQUEST_FAILED',
                loginid: snapshot.selectedLoginid,
                reason: 'Fresh account verification did not complete.',
                expiresAt: snapshot.expiresAt,
            }, invalidationAtStart);
        } finally {
            this.pendingControllers.delete(requestId);
        }
    }

    private snapshot(): SessionSnapshot {
        let authInfo: ReturnType<typeof getAuthInfo> = null;
        try {
            authInfo = getAuthInfo();
        } catch {
            authInfo = null;
        }
        const token = authInfo?.access_token ?? null;

        return {
            authorized: isAuthorized$.getValue(),
            authenticatedLoginid: authData$.getValue()?.loginid ?? null,
            selectedLoginid: localStorage.getItem('active_loginid'),
            token,
            expiresAt: authInfo?.expires_at ?? null,
            generation: authorizationGeneration.current,
        };
    }

    private isValidSnapshot(snapshot: SessionSnapshot): boolean {
        return (
            snapshot.authorized &&
            Boolean(snapshot.authenticatedLoginid) &&
            snapshot.authenticatedLoginid === snapshot.selectedLoginid &&
            Boolean(snapshot.token) &&
            Number.isSafeInteger(snapshot.expiresAt) &&
            snapshot.expiresAt > nowSeconds()
        );
    }

    private sameSession(before: SessionSnapshot, after: SessionSnapshot): boolean {
        return (
            before.authorized === after.authorized &&
            before.authenticatedLoginid === after.authenticatedLoginid &&
            before.selectedLoginid === after.selectedLoginid &&
            before.token === after.token &&
            before.expiresAt === after.expiresAt &&
            before.generation === after.generation &&
            this.isValidSnapshot(after)
        );
    }

    private async fetchWithTimeout(
        token: string,
        signal: AbortSignal,
    ): Promise<DerivAccount[]> {
        const authInfo = getAuthInfo();
        if (!authInfo?.access_token || authInfo.access_token !== token) {
            throw new Error('Authorization token changed before verification.');
        }

        const timeoutController = new AbortController();
        const timeout = setTimeout(() => timeoutController.abort(), 15000);
        const abort = () => timeoutController.abort();
        signal.addEventListener('abort', abort, { once: true });

        try {
            // The service performs the request; this local read only binds the
            // unexposed token to the snapshot and never returns it.
            return await DerivWSAccountsService.fetchFreshAccountsForUnder7(
                authInfo.access_token,
                timeoutController.signal,
            );
        } finally {
            clearTimeout(timeout);
            signal.removeEventListener('abort', abort);
        }
    }

    private evaluateAccounts(
        accounts: readonly DerivAccount[],
        snapshot: SessionSnapshot,
    ): Under7DemoVerificationResult {
        const matching = accounts.filter(
            account => account.account_id === snapshot.selectedLoginid,
        );

        if (matching.length > 1) {
            return {
                status: 'DUPLICATE_ACCOUNT',
                loginid: snapshot.selectedLoginid,
                reason: 'Fresh account metadata contains duplicate account IDs.',
                expiresAt: snapshot.expiresAt,
            };
        }

        if (matching.length === 0) {
            return {
                status: 'MISSING_METADATA',
                loginid: snapshot.selectedLoginid,
                reason: 'The selected account is absent from fresh metadata.',
                expiresAt: snapshot.expiresAt,
            };
        }

        const account = matching[0];
        if (account.status !== 'active') {
            return {
                status: 'MISSING_METADATA',
                loginid: snapshot.selectedLoginid,
                reason: 'The selected account is not active.',
                expiresAt: snapshot.expiresAt,
            };
        }

        if (account.is_virtual !== 1) {
            return {
                status: 'REAL_ACCOUNT',
                loginid: snapshot.selectedLoginid,
                reason: 'Fresh direct metadata identifies a real account.',
                expiresAt: snapshot.expiresAt,
            };
        }

        return {
            status: 'VERIFIED_DEMO',
            loginid: snapshot.selectedLoginid,
            reason: 'Fresh direct metadata identifies one active demo account.',
            expiresAt: snapshot.expiresAt,
        };
    }

    private finish(
        requestId: number,
        result: Under7DemoVerificationResult,
        expectedInvalidationCounter?: number,
    ): Under7DemoVerificationResult {
        if (
            requestId === this.requestCounter &&
            (expectedInvalidationCounter === undefined ||
                expectedInvalidationCounter === this.invalidationCounter)
        ) {
            this.currentResult = result;
            if (this.expiryTimer) clearTimeout(this.expiryTimer);
            this.expiryTimer = null;
            if (result.status === 'VERIFIED_DEMO' && result.expiresAt) {
                const delay = Math.max(
                    0,
                    result.expiresAt * 1000 - Date.now(),
                );
                this.expiryTimer = setTimeout(
                    () => this.invalidate('VERIFICATION_EXPIRED'),
                    delay,
                );
            }
            this.emit();
        }
        return result;
    }

    private emit(): void {
        this.listeners.forEach(listener => listener(this.currentResult));
    }
}

export const under7DemoAccountVerification =
    new Under7DemoAccountVerificationService();

export const getUnder7AuthorizationGeneration = (): number =>
    authorizationGeneration.current;

export { CONNECTION_STATUS };
