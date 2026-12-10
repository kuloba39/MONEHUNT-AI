export type Under7CorrectionApprovalRole =
    | 'STRATEGY_OWNER'
    | 'ENGINEERING';

export interface Under7CorrectionPayload {
    readonly triggerId: string;
    readonly originalRevision: number;
    readonly fieldPath: string;
    readonly originalValue: unknown;
    readonly correctedValue: unknown;
    readonly reason: string;
    readonly supportingEvidenceRefs: readonly string[];
    readonly payloadDigest: string;
}

/*
 * This is a contract for a future trusted authentication boundary, not a
 * client-constructible proof. No Under7 code currently creates or accepts
 * these approvals, because the repository has no authenticated principal
 * service for either required role.
 */
export interface Under7AuthenticatedCorrectionApproval {
    readonly approvalId: string;
    readonly role: Under7CorrectionApprovalRole;
    readonly authenticatedPrincipalId: string;
    readonly payloadDigest: string;
    readonly issuedAt: string;
    readonly expiresAt: string;
    readonly revokedAt: string | null;
}

export interface Under7CorrectionRequest {
    readonly payload: Under7CorrectionPayload;
}

export const validateUnder7CorrectionPayload = (
    payload: unknown,
): string[] => {
    if (payload === null || typeof payload !== 'object') {
        return ['CORRECTION_PAYLOAD_INVALID'];
    }

    const candidate = payload as Partial<Under7CorrectionPayload>;
    const issues: string[] = [];

    if (
        typeof candidate.triggerId !== 'string' ||
        candidate.triggerId.length === 0
    ) {
        issues.push('ORIGINAL_RECORD_ID_REQUIRED');
    }
    if (
        typeof candidate.originalRevision !== 'number' ||
        !Number.isSafeInteger(candidate.originalRevision) ||
        candidate.originalRevision < 1
    ) {
        issues.push('ORIGINAL_REVISION_INVALID');
    }
    if (
        typeof candidate.fieldPath !== 'string' ||
        candidate.fieldPath.length === 0
    ) {
        issues.push('CORRECTION_FIELD_REQUIRED');
    }
    if (
        typeof candidate.reason !== 'string' ||
        candidate.reason.trim().length === 0
    ) {
        issues.push('CORRECTION_REASON_REQUIRED');
    }
    if (
        !Array.isArray(candidate.supportingEvidenceRefs) ||
        candidate.supportingEvidenceRefs.length === 0 ||
        candidate.supportingEvidenceRefs.some(
            reference =>
                typeof reference !== 'string' ||
                reference.length === 0,
        )
    ) {
        issues.push('SUPPORTING_EVIDENCE_REQUIRED');
    }
    if (
        typeof candidate.payloadDigest !== 'string' ||
        candidate.payloadDigest.length === 0
    ) {
        issues.push('PAYLOAD_DIGEST_REQUIRED');
    }

    return issues;
};
