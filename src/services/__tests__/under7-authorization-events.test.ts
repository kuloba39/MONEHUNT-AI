import {
    clearAuthInfo,
    clearAccountType,
    setActiveLoginId,
    setAccountType,
    storeDerivAccounts,
    storeAuthInfo,
} from '../../external/deriv-core/auth/storage';
import { setSessionToken } from '../../utils/session-token-utils';
import { clearAuthData } from '../../utils/auth-utils';
import { DerivWSAccountsService } from '../derivws-accounts.service';
import {
    setAccountList,
    setAuthData,
    setIsAuthorized,
} from '../../external/bot-skeleton/services/api/observables/connection-status-stream';
import {
    getUnder7AuthorizationRevision,
    publishUnder7AuthorizationEvent,
    subscribeUnder7AuthorizationEvents,
} from '../under7-authorization-events';

describe('Under7 authorization mutation notifications', () => {
    beforeEach(() => {
        localStorage.clear();
    });

    it('publishes token replacement before auth_info changes', () => {
        localStorage.setItem('auth_info', 'old');
        let observedValue: string | null = null;
        const unsubscribe = subscribeUnder7AuthorizationEvents(event => {
            if (event.type === 'AUTH_SESSION_REPLACED') {
                observedValue = localStorage.getItem('auth_info');
            }
        });

        storeAuthInfo({
            access_token: 'new-token',
            token_type: 'Bearer',
            expires_in: 3600,
            expires_at: Math.floor(Date.now() / 1000) + 3600,
            scope: 'trade',
            refresh_token: 'refresh-token',
        });

        unsubscribe();
        expect(observedValue).toBe('old');
        expect(JSON.parse(localStorage.getItem('auth_info')!)).toEqual(
            expect.objectContaining({ access_token: 'new-token' }),
        );
    });

    it('publishes selected-account changes before the new value is stored', () => {
        localStorage.setItem('active_loginid', 'old-login');
        let observedValue: string | null = null;
        const unsubscribe = subscribeUnder7AuthorizationEvents(event => {
            if (event.type === 'SELECTED_ACCOUNT_CHANGED') {
                observedValue = localStorage.getItem('active_loginid');
            }
        });

        setActiveLoginId('new-login');

        unsubscribe();
        expect(observedValue).toBe('old-login');
        expect(localStorage.getItem('active_loginid')).toBe('new-login');
    });

    it('publishes account-type and session-token replacement before storage changes', () => {
        localStorage.setItem('account_type', 'real');
        localStorage.setItem('session_token', 'old-token');
        const observed: string[] = [];
        const unsubscribe = subscribeUnder7AuthorizationEvents(event => {
            if (event.type === 'ACCOUNT_TYPE_CHANGED') {
                observed.push(`type:${localStorage.getItem('account_type')}`);
            }
            if (event.type === 'AUTH_SESSION_REPLACED') {
                observed.push(`token:${localStorage.getItem('session_token')}`);
            }
        });

        setAccountType('demo');
        setSessionToken('new-token');
        clearAccountType();

        unsubscribe();
        expect(observed).toEqual(['type:real', 'token:old-token', 'type:demo']);
    });

    it('clears authentication synchronously and advances the revision', () => {
        const before = getUnder7AuthorizationRevision();
        let notified = false;
        const unsubscribe = subscribeUnder7AuthorizationEvents(event => {
            notified = event.type === 'AUTH_SESSION_CLEARED';
        });

        clearAuthInfo();

        unsubscribe();
        expect(notified).toBe(true);
        expect(getUnder7AuthorizationRevision()).toBeGreaterThan(before);
    });

    it('notifies before direct auth cleanup', () => {
        localStorage.setItem('active_loginid', 'VRTC123');
        localStorage.setItem('auth_info', 'canonical-auth');
        localStorage.setItem('deriv_accounts', 'canonical-accounts');
        const observed: Array<string | null> = [];
        const unsubscribe = subscribeUnder7AuthorizationEvents(event => {
            if (event.type === 'AUTHORIZATION_REVOKED') {
                observed.push(localStorage.getItem('active_loginid'));
            }
        });

        clearAuthData();

        unsubscribe();
        expect(observed).toEqual(['VRTC123']);
        expect(localStorage.getItem('active_loginid')).toBeNull();
        expect(localStorage.getItem('auth_info')).toBeNull();
        expect(localStorage.getItem('deriv_accounts')).toBeNull();
    });

    it('notifies before account cache replacement and clearing', () => {
        sessionStorage.setItem('deriv_accounts', 'old');
        localStorage.setItem('deriv_accounts', 'old');
        const observed: string[] = [];
        const unsubscribe = subscribeUnder7AuthorizationEvents(event => {
            if (event.type === 'ACCOUNT_LIST_REPLACED') {
                observed.push(
                    `${sessionStorage.getItem('deriv_accounts')}:${localStorage.getItem('deriv_accounts')}`,
                );
            }
        });

        DerivWSAccountsService.storeAccounts([]);
        DerivWSAccountsService.clearStoredAccounts();
        storeDerivAccounts([]);

        unsubscribe();
        expect(observed).toEqual(['old:old', '[]:old', 'null:old']);
    });

    it('publishes raw observable mutations synchronously', () => {
        const events: string[] = [];
        const unsubscribe = subscribeUnder7AuthorizationEvents(event => {
            events.push(event.type);
        });

        setAccountList([]);
        setAuthData(null);
        setIsAuthorized(true);

        unsubscribe();
        expect(events).toEqual([
            'ACCOUNT_LIST_REPLACED',
            'AUTHORIZATION_GRANTED',
        ]);
        setIsAuthorized(false);
    });

    it('keeps re-entrant publication FIFO and revision ordered', () => {
        const events: Array<{ type: string; revision: number }> = [];
        let nested = false;
        const unsubscribe = subscribeUnder7AuthorizationEvents(event => {
            events.push(event);
            if (!nested && event.type === 'AUTH_SESSION_REPLACED') {
                nested = true;
                publishUnder7AuthorizationEvent('AUTHORIZATION_REVOKED');
            }
        });
        const secondUnsubscribe = subscribeUnder7AuthorizationEvents(event => {
            events.push({ type: `second:${event.type}`, revision: event.revision });
        });

        publishUnder7AuthorizationEvent('AUTH_SESSION_REPLACED');

        unsubscribe();
        secondUnsubscribe();
        expect(events.map(event => event.type)).toEqual([
            'AUTH_SESSION_REPLACED',
            'second:AUTH_SESSION_REPLACED',
            'AUTHORIZATION_REVOKED',
            'second:AUTHORIZATION_REVOKED',
        ]);
        expect(events.map(event => event.revision)).toEqual([
            events[0].revision,
            events[0].revision,
            events[0].revision + 1,
            events[0].revision + 1,
        ]);
    });

    it('isolates subscriber failures', () => {
        const observed: string[] = [];
        const failing = subscribeUnder7AuthorizationEvents(() => {
            throw new Error('test listener failure');
        });
        const healthy = subscribeUnder7AuthorizationEvents(event => {
            observed.push(event.type);
        });

        expect(() => publishUnder7AuthorizationEvent('LOGOUT')).not.toThrow();

        failing();
        healthy();
        expect(observed).toContain('LOGOUT');
    });
});
