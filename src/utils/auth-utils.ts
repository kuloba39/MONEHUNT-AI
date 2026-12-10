import { clearAllAuthData } from '@/external/deriv-core/auth/storage';
import { publishUnder7AuthorizationEvent } from '@/services/under7-authorization-events';

/**
 * Utility functions for authentication-related operations
 */

/**
 * Clears authentication data from local storage and reloads the page
 */
export const clearAuthData = () => {
    publishUnder7AuthorizationEvent('AUTHORIZATION_REVOKED');
    clearAllAuthData();
};
