import type { TAuthData } from '../../types/api-types';
import type { Under7DemoVerificationStatus } from './under7-demo-account-verification';

export type Under7AccountGuardResult = {
    allowed: boolean;
    reason: string;
};

type Under7AccountGuardInput = {
    authorized: boolean;
    selectedLoginid: string | null;
    authData: TAuthData | null;
    freshVerificationStatus?: Under7DemoVerificationStatus | null;
    freshVerificationExpiresAt?: number | null;
    nowSeconds?: number;
};

const isFreshExpiry = (
    expiresAt: number | null | undefined,
    nowSeconds: number,
): expiresAt is number =>
    typeof expiresAt === 'number' &&
    Number.isSafeInteger(expiresAt) &&
    expiresAt > nowSeconds;

/**
 * Authoritative Under7 gate.
 *
 * Demo classification comes only from a fresh direct verification result and
 * the authenticated identity. Account-type metadata, login-ID prefixes and a
 * previous mount's verification are never accepted as authorization.
 */
export const evaluateUnder7DemoAccount = ({
    authorized,
    selectedLoginid,
    authData,
    freshVerificationStatus = null,
    freshVerificationExpiresAt = null,
    nowSeconds = Math.floor(Date.now() / 1000),
}: Under7AccountGuardInput): Under7AccountGuardResult => {
    if (
        !authorized ||
        freshVerificationStatus !== 'VERIFIED_DEMO'
    ) {
        return {
            allowed: false,
            reason: 'FRESH_DIRECT_DEMO_VERIFICATION_REQUIRED',
        };
    }

    if (!isFreshExpiry(freshVerificationExpiresAt, nowSeconds)) {
        return {
            allowed: false,
            reason: 'FRESH_DIRECT_DEMO_VERIFICATION_EXPIRED',
        };
    }

    if (!selectedLoginid || !authData?.loginid) {
        return {
            allowed: false,
            reason: 'ACCOUNT_IDENTITY_UNKNOWN',
        };
    }

    if (authData.loginid !== selectedLoginid) {
        return {
            allowed: false,
            reason: 'ACCOUNT_IDENTITY_CONFLICT',
        };
    }

    return {
        allowed: true,
        reason: 'FRESH_DIRECT_DEMO_ACCOUNT_VERIFIED',
    };
};
