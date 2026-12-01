import { ApiError } from '@papermorning/api-client';

export function apiStatus(error: unknown): number | undefined {
  return error instanceof ApiError ? error.status : undefined;
}
