import { applyDecorators } from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiCookieAuth,
  ApiProperty,
  ApiPropertyOptional,
  ApiResponse,
  ApiSchema,
} from '@nestjs/swagger';

/**
 * OpenAPI building blocks shared by every controller (contracts/openapi.json is generated from
 * the controllers and these DTOs; see bootstrap/openapi.ts). Documentation only: nothing here
 * changes validation, guards or response bodies.
 */

/** Security scheme names in the contract. */
export const SESSION_COOKIE_SCHEME = 'sessionCookie';
export const BEARER_SCHEME = 'bearerToken';

/** NestJS's error body: `message` is a string, or a list of validation messages (400). */
@ApiSchema({ name: 'ErrorResponse' })
export class ErrorResponseDto {
  @ApiProperty({ type: 'integer', example: 404 })
  statusCode!: number;

  @ApiProperty({
    oneOf: [{ type: 'string' }, { type: 'array', items: { type: 'string' } }],
    description: 'A message, or one message per failed constraint (validation errors).',
  })
  message!: string | string[];

  @ApiPropertyOptional({ example: 'Not Found' })
  error?: string;
}

const ERROR_DESCRIPTIONS: Record<number, string> = {
  400: 'Invalid request (validation errors or malformed parameters).',
  401: 'Not authenticated: no valid session cookie or Bearer token.',
  403: 'Forbidden (cross-site request with the session cookie, or a disabled operation).',
  404: 'Not found (also returned for resources owned by another reader).',
  409: 'Conflict with existing data.',
  429: 'Too many requests (rate limit).',
};

/** Documents NestJS error responses with the shared error body. */
export function ApiErrors(...statuses: number[]): MethodDecorator & ClassDecorator {
  return applyDecorators(
    ...statuses.map((status) =>
      ApiResponse({ status, description: ERROR_DESCRIPTIONS[status], type: ErrorResponseDto }),
    ),
  );
}

/**
 * Endpoints behind the global auth guard: the browser's HttpOnly session cookie, or the desktop
 * client's Bearer token (either one).
 */
export function ApiAuthenticated(): ClassDecorator & MethodDecorator {
  return applyDecorators(
    ApiCookieAuth(SESSION_COOKIE_SCHEME),
    ApiBearerAuth(BEARER_SCHEME),
    ApiErrors(401),
  );
}
