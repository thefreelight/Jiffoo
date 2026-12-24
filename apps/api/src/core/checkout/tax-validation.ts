import { ApiError } from '@/utils/api-errors';
import { TaxAddressError } from './tax-request';

export function validateTaxInput<T>(read: () => T): T {
  try {
    return read();
  } catch (error) {
    if (!(error instanceof TaxAddressError)) throw error;
    throw new ApiError('VALIDATION_ERROR', { issues: [{ path: 'taxAddress.country', code: error.issue }] });
  }
}
